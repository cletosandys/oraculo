// Notas de nomes de domínio: porte fiel de `segmentar`, `analisar` e
// `avaliar_coerencia` do Analisador de Domínios V50 (pesos e regras inalterados).

let VALIDAS = null, COMERCIAIS = null, EVITAR = null, GRUPO_POR_PALAVRA = null;
const cache = new Map();

/** Recebe o objeto de dados/vocabulario.json. */
export function configurarVocabulario(dados) {
  VALIDAS = new Set(dados.validas.split('\n'));
  COMERCIAIS = new Set(dados.comerciais);
  EVITAR = new Set(dados.evitar);
  GRUPO_POR_PALAVRA = new Map();
  for (const [grupo, termos] of Object.entries(dados.grupos)) for (const t of termos) GRUPO_POR_PALAVRA.set(t, grupo);
  cache.clear();
}

export const vocabularioPronto = () => VALIDAS !== null;

const VOGAIS = new Set('aeiou');

function chaveSegmentacao(partes) {
  let comerciais = 0, minimo = Infinity;
  for (const p of partes) { if (COMERCIAIS.has(p)) comerciais++; if (p.length < minimo) minimo = p.length; }
  return [comerciais, -partes.length, minimo];
}

function maiorChave(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** Melhor divisão do nome em 1 a 3 palavras do vocabulário ([] se nenhuma). */
export function segmentar(nome) {
  if (cache.has(nome)) return cache.get(nome);
  const opcoes = [];
  if (VALIDAS.has(nome)) opcoes.push([nome]);
  for (let i = 2; i < nome.length - 1; i++) {
    const a = nome.slice(0, i), resto = nome.slice(i);
    if (!VALIDAS.has(a)) continue;
    if (VALIDAS.has(resto)) opcoes.push([a, resto]);
    for (let j = 2; j < resto.length - 1; j++) {
      const b = resto.slice(0, j), c = resto.slice(j);
      if (VALIDAS.has(b) && VALIDAS.has(c)) opcoes.push([a, b, c]);
    }
  }
  let melhor = [];
  if (opcoes.length) {
    melhor = opcoes[0];
    let chave = chaveSegmentacao(melhor);
    for (const o of opcoes.slice(1)) {
      const k = chaveSegmentacao(o);
      if (maiorChave(k, chave)) { melhor = o; chave = k; }
    }
  }
  if (cache.size > 30000) cache.clear();
  cache.set(nome, melhor);
  return melhor;
}

const REGRAS_APLICACAO = [
  [['loan', 'bot'], 'automação financeira'], [['legal', 'ai'], 'tecnologia jurídica'],
  [['mold', 'finder', 'ai'], 'identificação de mofo com IA'], [['smart', 'pay'], 'pagamentos digitais'],
  [['image', 'ai'], 'tecnologia de imagens com IA'], [['byte', 'scale', 'ai'], 'infraestrutura tecnológica com IA'],
  [['cloud', 'data'], 'serviços de dados em nuvem'], [['code', 'lab'], 'desenvolvimento de software'],
  [['shop', 'online'], 'comércio eletrônico'], [['health', 'solutions'], 'soluções para saúde'],
  [['domain', 'host'], 'hospedagem de domínios'], [['cloud', 'backup'], 'backup em nuvem'],
  [['cloud', 'storage'], 'armazenamento em nuvem'], [['data', 'backup'], 'proteção e backup de dados'],
  [['code', 'review'], 'revisão de código'], [['code', 'test'], 'testes de software'],
  [['email', 'verify'], 'verificação de e-mails'], [['invoice', 'app'], 'aplicativo de faturamento'],
  [['pay', 'link'], 'links de pagamento'], [['loan', 'compare'], 'comparação de empréstimos'],
  [['legal', 'docs'], 'documentos jurídicos'], [['health', 'track'], 'monitoramento de saúde'],
  [['domain', 'check'], 'consulta de domínios'],
];
const TERMOS_GENERICOS = new Set(['ai', 'app', 'bot', 'cloud', 'code', 'data', 'digital', 'finance', 'market',
  'online', 'pay', 'shop', 'tech', 'legal', 'health', 'service', 'solutions', 'brand', 'media', 'domain', 'host', 'web']);

export function avaliarCoerencia(partes) {
  const palavras = new Set(partes);
  const aplicacoes = [...new Set(REGRAS_APLICACAO.filter(([t]) => t.every((p) => palavras.has(p))).map(([, d]) => d))];
  let classe = 'REVISÃO';
  if (aplicacoes.length) classe = 'IDENTIFICÁVEL';
  else if (palavras.size >= 2 && [...palavras].some((p) => TERMOS_GENERICOS.has(p))) classe = 'POSSÍVEL';
  return { padrao_identificado: aplicacoes.length > 0, aplicacoes, classe_semantica: classe };
}

/**
 * Nota de um domínio .com de 5 a 12 letras (mesmos critérios do Analisador).
 * Retorna null para domínios fora desse formato.
 */
export function avaliarNome(dominio) {
  dominio = dominio.trim().toLowerCase();
  if (!/^[a-z]+\.com$/.test(dominio)) return null;
  const nome = dominio.slice(0, -4);
  if (nome.length < 5 || nome.length > 12) return null;
  const motivos = [];
  let linguistica = 0, comercial = 0;

  if (nome.length <= 6) { linguistica += 5; motivos.push('muito curto'); }
  else if (nome.length <= 8) { linguistica += 4; motivos.push('curto'); }
  else if (nome.length <= 10) { linguistica += 2; motivos.push('comprimento moderado'); }
  else { linguistica += 1; motivos.push('mais longo'); }

  const taxaVogais = [...nome].filter((c) => VOGAIS.has(c)).length / nome.length;
  if (taxaVogais >= 0.25 && taxaVogais <= 0.55) { linguistica += 2; motivos.push('proporção de vogais favorável'); }
  else { linguistica -= 2; motivos.push('proporção de vogais desfavorável'); }

  const partes = segmentar(nome);
  const unidades = partes.length ? partes : [nome];
  let maiorGrupo = 0;
  for (const u of unidades) for (const g of u.match(/[bcdfghjklmnpqrstvwxyz]+/g) || []) maiorGrupo = Math.max(maiorGrupo, g.length);
  if (maiorGrupo >= 4) { linguistica -= 4; motivos.push('grupo consonantal difícil'); }
  else if (maiorGrupo === 3) { linguistica -= 2; motivos.push('grupo consonantal a avaliar'); }

  const repeticao = /(.)\1\1/.test(nome);
  if (repeticao) { linguistica -= 2; motivos.push('três letras repetidas'); }

  const termosComerciais = partes.filter((p) => COMERCIAIS.has(p));
  const temEvitar = partes.some((p) => EVITAR.has(p));

  if (partes.length) {
    linguistica += partes.length === 1 ? 4 : 2;
    motivos.push(partes.length === 1 ? 'palavra reconhecida' : `${partes.length} palavras reconhecidas`);
    if (termosComerciais.length && !temEvitar) {
      comercial += 5;
      const maisLongo = termosComerciais.reduce((m, t) => (t.length > m.length ? t : m));
      motivos.push('termo comercial: ' + maisLongo);
    }
  } else {
    motivos.push('sem segmentação lexical completa');
    if (nome.includes('kc')) { linguistica -= 2; motivos.push('sequência kc: revisar pronúncia'); }
  }
  if (temEvitar) { linguistica -= 5; motivos.push('termo a evitar'); }

  const total = linguistica + comercial;
  let categoria;
  if (termosComerciais.length && total >= 5 && !temEvitar) categoria = 'COMERCIAL';
  else if (!partes.length && nome.length >= 5 && nome.length <= 9 && maiorGrupo <= 2
    && taxaVogais >= 0.25 && taxaVogais <= 0.60 && !repeticao && !nome.includes('kc')) categoria = 'POSSÍVEL MARCA INVENTADA';
  else if (total >= 3 && linguistica >= 2) categoria = 'REVISÃO MANUAL';
  else categoria = 'BAIXA PRIORIDADE';

  const grupos = [...new Set(partes.filter((p) => GRUPO_POR_PALAVRA.has(p)).map((p) => GRUPO_POR_PALAVRA.get(p)))].sort();
  const coerencia = avaliarCoerencia(partes);
  return {
    dominio, total, linguistica, comercial, categoria, partes, motivos,
    termos_comerciais: termosComerciais.length, grupos_comerciais: grupos,
    aplicacoes: coerencia.aplicacoes, classe_semantica: coerencia.classe_semantica,
  };
}

/** Ordenação do Analisador: total, comercial, linguística (decrescentes), domínio. */
export function compararNotas(a, b) {
  return (b.total - a.total) || (b.comercial - a.comercial) || (b.linguistica - a.linguistica)
    || (a.dominio < b.dominio ? -1 : a.dominio > b.dominio ? 1 : 0);
}
