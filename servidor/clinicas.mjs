// ============================================================
// O host é o domínio próprio de uma clínica? (desenho §4.7.2, item 6)
//
// Quem sabe é a API: GET /api/public/seo/host?host=<host> devolve
// { tipo: 'clinica', clinica: { id, slug, nome } } (200) ou 404 (rota 29 da
// P7). A resposta fica num cache LRU de 1.000 hosts por 60 s, inclusive a
// negativa (L2-13: o servidor antigo guardava um item por Host recebido e
// nunca apagava, e cada host novo era uma consulta ao banco).
//
// Erro de rede, 5xx e 429 não entram no cache: o host fica "indisponivel"
// (o `front` responde 503), ou, se já houve uma resposta para ele, vale a
// última, mesmo vencida.
//
// Até a P7 publicar a rota, a API responde 404 para todo host, e todo
// domínio de clínica dá 404 seco: o comportamento do contrato para "não é
// de clínica".
// ============================================================

export function criarVerificadorDeClinicas({
  apiUrl,
  ttlMs = 60_000,
  maximo = 1000,
  tempoMs = 3000,
  buscar = globalThis.fetch,
  agora = Date.now,
} = {}) {
  /** host → { valor, ate } na ordem de uso (o primeiro é o mais antigo) */
  const cache = new Map();
  /** host → a consulta em andamento (dez pedidos ao mesmo host novo fazem uma consulta) */
  const emAndamento = new Map();

  const guardar = (host, valor) => {
    cache.delete(host);
    cache.set(host, { valor, ate: agora() + ttlMs });
    while (cache.size > maximo) cache.delete(cache.keys().next().value);
  };

  async function perguntar(host, extras) {
    const url = `${apiUrl}/api/public/seo/host?host=${encodeURIComponent(host)}`;
    const headers = { Accept: 'application/json', 'X-Forwarded-Host': host };
    if (extras.xff) headers['X-Forwarded-For'] = extras.xff;
    if (extras.requestId) headers['X-Request-Id'] = extras.requestId;
    const r = await buscar(url, { headers, signal: AbortSignal.timeout(tempoMs) });
    if (r.status === 200) {
      const corpo = await r.json().catch(() => null);
      if (corpo?.tipo === 'clinica' && corpo.clinica) return { estado: 'clinica', clinica: corpo.clinica };
      return { estado: 'nao' };
    }
    // a resposta "não é de clínica" é o 404; 400 (host malformado) também é definitiva
    if (r.status === 404 || r.status === 400) { await r.body?.cancel?.(); return { estado: 'nao' }; }
    await r.body?.cancel?.();
    throw new Error(`a API respondeu ${r.status} para o host`);
  }

  /**
   * @returns {Promise<{ estado: 'clinica', clinica: { id, slug, nome } } | { estado: 'nao' } | { estado: 'indisponivel' }>}
   */
  async function consultar(host, extras = {}) {
    const guardado = cache.get(host);
    if (guardado && guardado.ate > agora()) {
      cache.delete(host);
      cache.set(host, guardado); // vai para o fim: usado agora
      return guardado.valor;
    }
    let consulta = emAndamento.get(host);
    if (!consulta) {
      consulta = perguntar(host, extras)
        .then(valor => { guardar(host, valor); return valor; })
        .catch(() => (cache.get(host)?.valor ?? { estado: 'indisponivel' }))
        .finally(() => emAndamento.delete(host));
      emAndamento.set(host, consulta);
    }
    return consulta;
  }

  return { consultar, tamanho: () => cache.size, limpar: () => cache.clear() };
}
