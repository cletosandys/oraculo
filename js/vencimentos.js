// Vencimentos: situação de registro de domínios via RDAP, no navegador.
// Porte de oraculo/vencimentos.py. A rede fica isolada em `buscar` (substituível
// nos testes); a data de referência é sempre um parâmetro.

import { lerRegistros } from './csv.js';

export const VERSAO_VENCIMENTOS = '2.0.0-web';
export const BOOTSTRAP_IANA = 'https://data.iana.org/rdap/dns.json';
const CABECALHOS_DOMINIO = new Set(['dominio', 'domínio', 'domain', 'dominios', 'domínios']);

export const CAMPOS_SAIDA = ['dominio', 'situacao', 'dias_para_vencer', 'expiracao', 'registro',
  'ultima_alteracao', 'status_rdap', 'servidor_rdap', 'data_referencia', 'detalhe', 'versao'];

export const SITUACOES = {
  nao_registrado: { rotulo: 'Livre', texto: 'RDAP respondeu 404: domínio não encontrado (provavelmente livre para registro).' },
  pendente_exclusao: { rotulo: 'Pendente de exclusão', texto: 'Vencido e prestes a ser liberado (poucos dias).' },
  em_resgate: { rotulo: 'Em resgate', texto: 'Vencido; o titular ainda pode recuperar.' },
  vencido: { rotulo: 'Vencido', texto: 'Data de expiração anterior à data de referência.' },
  a_vencer: { rotulo: 'A vencer', texto: 'Expira dentro da janela de dias informada.' },
  em_dia: { rotulo: 'Em dia', texto: 'Expira depois da janela de dias informada.' },
  sem_data_expiracao: { rotulo: 'Sem data', texto: 'Registrado, mas o RDAP não informa a expiração.' },
  tld_sem_rdap: { rotulo: 'Extensão sem RDAP', texto: 'A extensão não tem servidor RDAP na lista da IANA.' },
  dominio_invalido: { rotulo: 'Inválido', texto: 'O texto não é um nome de domínio válido.' },
  erro: { rotulo: 'Erro', texto: 'Falha na consulta (rede, limite de consultas ou resposta inesperada).' },
};

export class ErroVencimentos extends Error {}
export class ErroHTTP extends Error {
  constructor(codigo, espera = null) { super(`HTTP ${codigo}`); this.codigo = codigo; this.espera = espera; }
}

const ROTULO = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Domínio em minúsculas/ASCII (IDN → punycode) ou null se inválido. */
export function normalizar(texto) {
  let d = String(texto).trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  d = d.split('/')[0].split('?')[0].split('#')[0].split(':')[0].replace(/^\.+|\.+$/g, '');
  if (d.startsWith('www.')) d = d.slice(4);
  if (!d || !d.includes('.')) return null;
  if (/[^\x00-\x7f]/.test(d)) {
    try { d = new URL('http://' + d + '/').hostname; } catch { return null; }
  }
  const rotulos = d.split('.');
  if (d.length > 253 || !rotulos.every((r) => ROTULO.test(r)) || /^\d+$/.test(rotulos[rotulos.length - 1])) return null;
  return d;
}

/** Lista de [bruto, dominio|null] sem repetições, a partir de texto CSV/TXT. */
export function lerLista(texto, separador = ',') {
  const linhas = lerRegistros(texto, { separador, strict: false })
    .map((r) => r.campos).filter((l) => l.length && l.some((c) => c.trim()));
  if (!linhas.length) throw new ErroVencimentos('Nenhum domínio encontrado.');
  let coluna = 0, dados = linhas;
  const cab = linhas[0].map((c) => c.trim().toLowerCase());
  const i = cab.findIndex((n) => CABECALHOS_DOMINIO.has(n));
  if (i >= 0) { coluna = i; dados = linhas.slice(1); }
  const vistos = new Set(), saida = [];
  for (const l of dados) {
    const bruto = coluna < l.length ? l[coluna].trim() : '';
    if (!bruto) continue;
    const dominio = normalizar(bruto);
    const chave = dominio || bruto;
    if (!vistos.has(chave)) { vistos.add(chave); saida.push([bruto, dominio]); }
  }
  return saida;
}

// ------------------------------------------------------------------ rede

export async function buscar(url, tempoLimite = 20000) {
  const controle = new AbortController();
  const relogio = setTimeout(() => controle.abort(), tempoLimite);
  try {
    const r = await fetch(url, { headers: { Accept: 'application/rdap+json, application/json' },
      signal: controle.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) {
      const ra = r.headers.get('Retry-After');
      throw new ErroHTTP(r.status, ra && /^\d+$/.test(ra) ? Number(ra) : null);
    }
    return await r.json();
  } finally { clearTimeout(relogio); }
}

export async function carregarBootstrap(buscarFn = buscar, url = BOOTSTRAP_IANA) {
  const dados = await buscarFn(url);
  const mapa = {};
  for (const [extensoes, urls] of dados.services || []) {
    const base = urls.find((u) => u.startsWith('https://')) || urls[0];
    if (base) for (const ext of extensoes) mapa[ext.toLowerCase()] = base.endsWith('/') ? base : base + '/';
  }
  if (!Object.keys(mapa).length) throw new ErroVencimentos('Lista oficial de servidores RDAP (IANA) vazia ou inválida.');
  return mapa;
}

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Consulta RDAP com intervalo mínimo por servidor e repetição em 429/5xx/rede. */
export class Consultor {
  constructor(bootstrap, { buscarFn = buscar, intervalo = 1.5, tentativas = 3, dormir = (s) => esperar(s * 1000),
    relogio = () => performance.now() / 1000 } = {}) {
    Object.assign(this, { bootstrap, buscarFn, intervalo, tentativas, dormir, relogio });
    this.ultima = new Map();
  }

  servidor(dominio) { return this.bootstrap[dominio.split('.').pop()] || null; }

  async aguardar(base) {
    const decorrido = this.relogio() - (this.ultima.has(base) ? this.ultima.get(base) : -Infinity);
    if (decorrido < this.intervalo) await this.dormir(this.intervalo - decorrido);
    this.ultima.set(base, this.relogio());
  }

  /** [json|null, base]; null = 404. ['sem_rdap', null] se a extensão não tem RDAP. */
  async consultar(dominio) {
    const base = this.servidor(dominio);
    if (!base) return ['sem_rdap', null];
    let espera = this.intervalo;
    for (let t = 1; t <= this.tentativas; t++) {
      await this.aguardar(base);
      try {
        return [await this.buscarFn(base + 'domain/' + dominio), base];
      } catch (erro) {
        if (erro instanceof ErroHTTP) {
          if (erro.codigo === 404) return [null, base];
          if (erro.codigo !== 429 && erro.codigo < 500) throw erro;
          if (t === this.tentativas) throw erro;
          espera = Math.max(espera * 2, erro.espera || 0);
        } else {
          if (t === this.tentativas) throw erro;
          espera *= 2;
        }
        await this.dormir(espera);
      }
    }
    throw new ErroVencimentos('tentativas esgotadas');
  }
}

// ------------------------------------------------------------------ classificação

/** 'AAAA-MM-DD...' → dias desde 1970 (só a parte de data, como .date() no Python). */
function diaDe(texto) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(texto || '');
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return t / 86400000;
}

const isoDe = (dia) => new Date(dia * 86400000).toISOString().slice(0, 10);

function evento(rdap, acao) {
  for (const ev of rdap.events || []) if (String(ev.eventAction || '').toLowerCase() === acao) return diaDe(ev.eventDate);
  return null;
}

/** Classifica resposta RDAP (objeto) ou null (404). dataReferencia: 'AAAA-MM-DD'. */
export function classificar(rdap, dataReferencia, janelaDias) {
  if (rdap === null) return { situacao: 'nao_registrado' };
  const ref = diaDe(dataReferencia);
  const status = (rdap.status || []).map((s) => String(s).toLowerCase());
  const exp = evento(rdap, 'expiration'), reg = evento(rdap, 'registration'), alt = evento(rdap, 'last changed');
  const linha = { expiracao: exp !== null ? isoDe(exp) : '', registro: reg !== null ? isoDe(reg) : '',
    ultima_alteracao: alt !== null ? isoDe(alt) : '', status_rdap: status.join(' | '),
    dias_para_vencer: exp !== null ? exp - ref : '' };
  if (status.some((s) => s.includes('pending delete'))) linha.situacao = 'pendente_exclusao';
  else if (status.some((s) => s.includes('redemption period'))) linha.situacao = 'em_resgate';
  else if (exp === null) linha.situacao = 'sem_data_expiracao';
  else if (exp < ref) linha.situacao = 'vencido';
  else if (linha.dias_para_vencer <= janelaDias) linha.situacao = 'a_vencer';
  else linha.situacao = 'em_dia';
  return linha;
}

/** Uma linha completa do relatório para um domínio. */
export async function verificar(bruto, dominio, consultor, dataReferencia, janelaDias) {
  const linha = Object.fromEntries(CAMPOS_SAIDA.map((c) => [c, '']));
  Object.assign(linha, { dominio: dominio || bruto, data_referencia: dataReferencia, versao: VERSAO_VENCIMENTOS });
  if (!dominio) { linha.situacao = 'dominio_invalido'; return linha; }
  let rdap, base;
  try {
    [rdap, base] = await consultor.consultar(dominio);
  } catch (erro) {
    const detalhe = erro instanceof ErroHTTP ? erro.message
      : `${erro.name === 'AbortError' ? 'Tempo esgotado' : erro.name}: ${erro.message}`.slice(0, 200);
    Object.assign(linha, { situacao: 'erro', detalhe, servidor_rdap: consultor.servidor(dominio) || '' });
    return linha;
  }
  if (rdap === 'sem_rdap') { linha.situacao = 'tld_sem_rdap'; return linha; }
  linha.servidor_rdap = base;
  Object.assign(linha, classificar(rdap, dataReferencia, janelaDias));
  return linha;
}

/** Data local de hoje no formato AAAA-MM-DD. */
export function hoje() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
