// Análise de CSV: porte fiel de csv_entrada, perfil, detectores, motor,
// relacoes e descoberta do Oráculo V1 (Python). Sem rede, relógio ou acaso.

import { lerRegistros, decodificar, ErroCSV } from './csv.js';
import { fsum, mediana, quartisInclusivos, medianaFinita, numero, maior, menor } from './numeros.js';

export const VERSAO = '2.0.0-web';
export const VERSAO_RELACOES = '1.0.0-experimental';
export const VERSAO_DESCOBERTA = '1.2.0-experimental';
const CONSTANTE_MAD = 0.6744897501960817;
const TOLERANCIA = 1e-12;

export class ErroEntrada extends Error {}

async function sha256(bytes) {
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** csv_entrada.ler_csv */
export async function lerCSV(bytes, separador = ',', codificacao = 'utf-8-sig') {
  let texto;
  try {
    texto = decodificar(bytes, codificacao);
  } catch (e) { throw new ErroEntrada(`Não foi possível ler o CSV: ${e.message}`); }
  if (texto.includes('\0')) throw new ErroEntrada('CSV contém caractere NUL; confirme a codificação.');
  let registrosBrutos;
  try {
    registrosBrutos = lerRegistros(texto, { separador, strict: true });
  } catch (e) {
    throw new ErroEntrada(e instanceof ErroCSV ? e.message : String(e));
  }
  if (!registrosBrutos.length || !registrosBrutos[0].campos.length) throw new ErroEntrada('CSV vazio ou sem cabeçalho.');
  const colunas = registrosBrutos[0].campos.map((c) => c.trim());
  if (colunas.some((c) => !c) || new Set(colunas).size !== colunas.length) {
    throw new ErroEntrada('Cabeçalhos devem ser preenchidos e únicos após remover espaços externos.');
  }
  const registros = [], problemas = [];
  registrosBrutos.slice(1).forEach((r, i) => {
    const origem = { registro: i + 1, linha_inicio: r.inicio, linha_fim: r.fim };
    if (r.campos.length !== colunas.length) {
      problemas.push({ tipo: 'estrutura', origem, esperado: colunas.length, observado: r.campos.length, valores: r.campos });
    } else {
      const valores = {};
      colunas.forEach((c, k) => { valores[c] = r.campos[k]; });
      registros.push({ origem, valores });
    }
  });
  return { sha256: await sha256(bytes), colunas, registros, problemas, total_registros: registrosBrutos.length - 1 };
}

/** perfil.criar_perfil */
export function criarPerfil(entrada, tipos, decimal = '.') {
  if (decimal !== '.' && decimal !== ',') throw new ErroEntrada('Decimal deve ser ponto ou vírgula.');
  if (Object.keys(tipos).some((c) => !entrada.colunas.includes(c))) throw new ErroEntrada('Tipos devem mapear nomes de colunas existentes.');
  if (Object.values(tipos).some((t) => t !== 'texto' && t !== 'numero')) throw new ErroEntrada('Tipos permitidos: texto e numero.');
  const perfis = {}, numericos = {}, invalidos = [];
  for (const coluna of entrada.colunas) {
    const tipo = tipos[coluna] || 'texto';
    const valores = [], ausentes = [], numeros = [];
    for (const registro of entrada.registros) {
      const valor = registro.valores[coluna];
      if (!valor.trim()) { ausentes.push(registro.origem); continue; }
      valores.push(valor);
      if (tipo === 'numero') {
        try { numeros.push([numero(valor, decimal), registro.origem, valor]); }
        catch { invalidos.push({ coluna, origem: registro.origem, valor }); }
      }
    }
    const p = { tipo, preenchidos: valores.length, ausentes: ausentes.length,
      distintos: new Set(valores).size, origens_ausentes: ausentes };
    if (tipo === 'numero') {
      const ns = numeros.map((n) => n[0]);
      Object.assign(p, { numeros_validos: ns.length,
        minimo: ns.length ? menor(ns) : null, maximo: ns.length ? maior(ns) : null,
        mediana: ns.length ? medianaFinita(ns) : null });
    }
    perfis[coluna] = p;
    numericos[coluna] = numeros;
  }
  return { perfis, numericos, invalidos };
}

function achado(tipo, classificacao, coluna, evidencias, metodo, parametros, referencia, explicacao) {
  return { tipo, classificacao, coluna, evidencias, metodo, parametros, referencia, explicacao };
}

/** detectores.detectar_qualidade */
export function detectarQualidade(entrada, perfis, invalidos) {
  const saida = [];
  for (const problema of entrada.problemas) {
    saida.push(achado('estrutura', 'qualidade', null, [problema], 'numero_colunas', {},
      { colunas: entrada.colunas.length }, 'Registro excluído do perfil por número incorreto de colunas.'));
  }
  for (const [coluna, perfil] of Object.entries(perfis)) {
    if (perfil.ausentes) {
      saida.push(achado('ausencia', 'qualidade', coluna, perfil.origens_ausentes.map((o) => ({ origem: o })),
        'vazio_apos_strip', {}, { quantidade: perfil.ausentes }, 'Células vazias ou contendo apenas espaços.'));
    }
  }
  for (const item of invalidos) {
    saida.push(achado('numero_invalido', 'qualidade', item.coluna, [item], 'conversao_numero_finito', {}, {},
      'Valor excluído das estatísticas numéricas; confirme tipo e decimal.'));
  }
  const vistos = new Map();
  for (const registro of entrada.registros) {
    const chave = JSON.stringify(entrada.colunas.map((c) => registro.valores[c]));
    if (vistos.has(chave)) {
      saida.push(achado('duplicata', 'qualidade', null, [registro], 'igualdade_exata_registro', {},
        { primeira_origem: vistos.get(chave) }, 'Registro igual ao anterior indicado; pode ser repetição legítima.'));
    } else vistos.set(chave, registro.origem);
  }
  return saida;
}

/** detectores.detectar_anomalias (IQR e MAD) */
export function detectarAnomalias(numericos, fatorIqr, limiteMad, minimo) {
  const saida = [], avisos = [];
  for (const [coluna, itens] of Object.entries(numericos)) {
    if (!itens.length) continue;
    if (itens.length < minimo) {
      avisos.push(`${coluna}: ${itens.length} números válidos; mínimo para detectores: ${minimo}.`);
      continue;
    }
    const ns = itens.map((i) => i[0]);
    const escala = maior(ns.map(Math.abs)) || 1.0;
    const xs = ns.map((x) => x / escala);
    const [q1, , q3] = quartisInclusivos(xs);
    const iqr = q3 - q1;
    const med = mediana(xs);
    const mad = mediana(xs.map((x) => Math.abs(x - med)));
    for (const [metodo, dispersao] of [['iqr', iqr], ['mad', mad]]) {
      if (dispersao === 0) {
        avisos.push(`${coluna}: ${metodo} com dispersão zero; regra não aplicada.`);
        continue;
      }
      const evidencias = [];
      for (const [valor, origem, bruto] of itens) {
        const x = valor / escala;
        const sinalizado = metodo === 'iqr'
          ? (x < q1 - fatorIqr * iqr || x > q3 + fatorIqr * iqr)
          : Math.abs(x - med) / mad > limiteMad / CONSTANTE_MAD;
        if (sinalizado) evidencias.push({ origem, valor, valor_original: bruto });
      }
      if (evidencias.length) {
        const ref = metodo === 'iqr'
          ? { amostra: ns.length, escala, q1_normalizado: q1, q3_normalizado: q3, iqr_normalizado: iqr }
          : { amostra: ns.length, escala, mediana_normalizada: med, mad_normalizado: mad };
        saida.push(achado('valor_extremo', 'anomalia_estatistica', coluna, evidencias, metodo,
          metodo === 'iqr' ? { fator: fatorIqr } : { limite: limiteMad, constante: CONSTANTE_MAD },
          ref, 'Extremo segundo regra descritiva; não comprova erro, fraude ou causa.'));
      }
    }
  }
  return { achados: saida, avisos };
}

function positivoFinito(nome, v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new ErroEntrada(`${nome} deve ser um número finito positivo.`);
}

/** motor.analisar, recebendo o resultado de lerCSV. */
export function analisar(entrada, { tipos = {}, separador = ',', codificacao = 'utf-8-sig', decimal = '.',
  fatorIqr = 1.5, limiteMad = 3.5, minimo = 8 } = {}) {
  positivoFinito('fator_iqr', fatorIqr);
  positivoFinito('limite_mad', limiteMad);
  if (!Number.isInteger(minimo) || minimo < 4) throw new ErroEntrada('minimo deve ser um inteiro maior ou igual a 4.');
  const { perfis, numericos, invalidos } = criarPerfil(entrada, tipos, decimal);
  const qualidade = detectarQualidade(entrada, perfis, invalidos);
  const { achados: anomalias, avisos } = detectarAnomalias(numericos, fatorIqr, limiteMad, minimo);
  const achados = [...qualidade, ...anomalias];
  achados.forEach((a, i) => { a.id = 'A' + String(i + 1).padStart(6, '0'); });
  const tiposCompletos = {};
  entrada.colunas.forEach((c) => { tiposCompletos[c] = tipos[c] || 'texto'; });
  return {
    versao: VERSAO,
    entrada: { sha256: entrada.sha256, total_registros: entrada.total_registros,
      registros_validos: entrada.registros.length, registros_excluidos: entrada.problemas.length, colunas: entrada.colunas },
    configuracao: { separador, codificacao, decimal, tipos: tiposCompletos, fator_iqr: fatorIqr,
      limite_mad: limiteMad, minimo, quantis: 'inclusive', ausencia: 'vazio_apos_strip' },
    perfil: perfis, achados, avisos, hipoteses: [],
    limites: ['Análise descritiva; sem inferência causal ou significância estatística.',
      'Duplicatas permanecem na amostra.', 'Regras IQR e MAD podem sinalizar o mesmo registro.'],
  };
}

// ------------------------------------------------------------ relações

const LIMITACOES = [
  'Pearson descreve associação linear; não demonstra causalidade ou significância estatística.',
  'Extremos podem dominar o coeficiente; nenhuma observação é removida por ser extrema.',
  'Exclusão por pares pode introduzir viés e produzir amostras diferentes entre relações.',
  'Duplicatas permanecem na amostra e não garantem observações independentes.',
  'Ponto flutuante pode perder precisão; o mínimo de pares é uma regra operacional.',
];

function centrar(valores) {
  const escala = maior(valores.map(Math.abs)) || 1.0;
  const xs = valores.map((v) => v / escala);
  const media = fsum(xs) / xs.length;
  const desvios = xs.map((v) => v - media);
  if (maior(xs) - menor(xs) <= TOLERANCIA) return null;
  const escalaDesvios = maior(desvios.map(Math.abs));
  return desvios.map((d) => d / escalaDesvios);
}

function pearson(pares, colunas, minimo) {
  const diagnosticos = [];
  if (pares.length < minimo) {
    diagnosticos.push({ codigo: 'amostra_insuficiente', mensagem: `${pares.length} pares válidos; mínimo configurado: ${minimo}.` });
  }
  const series = colunas.map((c) => pares.map((p) => p.valores[c]));
  const constantes = colunas.filter((c, i) => series[i].length && menor(series[i]) === maior(series[i]));
  if (constantes.length) diagnosticos.push({ codigo: 'coluna_constante', colunas: constantes, mensagem: 'Sem variabilidade na amostra pareada.' });
  if (diagnosticos.length) return [null, diagnosticos[0].codigo, diagnosticos];
  const centradas = series.map(centrar);
  const instaveis = colunas.filter((c, i) => centradas[i] === null);
  if (instaveis.length) {
    return [null, 'instabilidade_numerica', [{ codigo: 'instabilidade_numerica', colunas: instaveis,
      mensagem: 'Amplitude relativa muito pequena para cálculo confiável.' }]];
  }
  const [x, y] = centradas;
  const sx = Math.sqrt(fsum(x.map((v) => v * v)));
  const sy = Math.sqrt(fsum(y.map((v) => v * v)));
  const r = fsum(x.map((a, i) => (a / sx) * (y[i] / sy)));
  if (!Number.isFinite(r) || Math.abs(r) > 1 + TOLERANCIA) {
    return [null, 'instabilidade_numerica', [{ codigo: 'instabilidade_numerica',
      mensagem: 'Cálculo não confiável: Coeficiente não finito ou fora do intervalo admissível.' }]];
  }
  return [Math.max(-1, Math.min(1, r)), 'calculada', []];
}

/** relacoes.analisar_relacoes */
export function analisarRelacoes(entrada, { tipos, separador = ',', codificacao = 'utf-8-sig', decimal = '.', minimo = 8 } = {}) {
  if (!Number.isInteger(minimo) || minimo < 3) throw new ErroEntrada('minimo deve ser um inteiro maior ou igual a 3 (padrão: 8).');
  if (decimal !== '.' && decimal !== ',') throw new ErroEntrada('Decimal deve ser ponto ou vírgula.');
  if (Object.keys(tipos).some((c) => !entrada.colunas.includes(c))) throw new ErroEntrada('Tipos contêm coluna inexistente no CSV.');
  const colunas = entrada.colunas.filter((c) => tipos[c] === 'numero');
  if (colunas.length < 2) throw new ErroEntrada('Declare pelo menos duas colunas numéricas para analisar relações.');
  const convertidos = entrada.registros.map((registro) => {
    const celulas = {};
    for (const c of colunas) {
      const bruto = registro.valores[c];
      let valor = null, motivo = null;
      if (!bruto.trim()) motivo = 'ausencia';
      else { try { valor = numero(bruto, decimal); } catch { motivo = 'valor_invalido'; } }
      celulas[c] = { valor, valor_original: bruto, motivo };
    }
    return [registro.origem, celulas];
  });
  const relacoes = [];
  for (let i = 0; i < colunas.length; i++) {
    for (let k = i + 1; k < colunas.length; k++) {
      const a = colunas[i], b = colunas[k];
      const pares = [], excluidos = [];
      const contagens = { ausencia: 0, valor_invalido: 0, estrutura: entrada.problemas.length };
      for (const p of entrada.problemas) {
        excluidos.push({ origem: p.origem, motivos: { registro: 'estrutura' }, valores_originais: p.valores,
          esperado: p.esperado, observado: p.observado });
      }
      for (const [origem, celulas] of convertidos) {
        const motivos = {};
        for (const c of [a, b]) if (celulas[c].motivo) motivos[c] = celulas[c].motivo;
        const brutos = { [a]: celulas[a].valor_original, [b]: celulas[b].valor_original };
        if (Object.keys(motivos).length) {
          excluidos.push({ origem, motivos, valores_originais: brutos });
          for (const m of new Set(Object.values(motivos))) contagens[m] += 1;
        } else {
          pares.push({ origem, valores: { [a]: celulas[a].valor, [b]: celulas[b].valor }, valores_originais: brutos });
        }
      }
      excluidos.sort((x, y) => x.origem.registro - y.origem.registro);
      const [r, estado, diagnosticos] = pearson(pares, [a, b], minimo);
      relacoes.push({ id: 'R' + String(relacoes.length + 1).padStart(6, '0'), colunas: [a, b],
        classificacao: 'exploratoria', metodo: 'pearson', estado, coeficiente: r, diagnosticos,
        parametros: { minimo, tolerancia_amplitude_relativa: TOLERANCIA, tolerancia_intervalo_coeficiente: TOLERANCIA },
        amostra: { candidatos: entrada.total_registros, utilizados: pares.length, excluidos: excluidos.length, exclusoes_por_motivo: contagens },
        pares_utilizados: pares, pares_excluidos: excluidos, limitacoes: [...LIMITACOES] });
    }
  }
  const tiposCompletos = {};
  entrada.colunas.forEach((c) => { tiposCompletos[c] = tipos[c] || 'texto'; });
  return { versao_relacoes: VERSAO_RELACOES,
    entrada: { sha256: entrada.sha256, total_registros: entrada.total_registros, colunas: entrada.colunas },
    configuracao: { tipos: tiposCompletos, decimal, separador, codificacao, minimo }, relacoes };
}

const CRITERIOS_ORDEM = [
  'Relações calculadas antes das indefinidas.',
  'Calculadas: abs(coeficiente) decrescente, sem arredondamento prévio.',
  'Empate: pares utilizados decrescente; depois ordem original no cabeçalho.',
  'Indefinidas: ordem original no cabeçalho.',
];

/** descoberta.descobrir_relacoes */
export function descobrirRelacoes(entrada, { tipos, separador = ',', codificacao = 'utf-8-sig', decimal = '.',
  minimo = 8, limiarR = 0.98, coberturaMinima = 0.8 } = {}) {
  for (const [nome, v] of [['limiar_r', limiarR], ['cobertura_minima', coberturaMinima]]) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new ErroEntrada(`${nome} deve ser um número finito entre 0 e 1.`);
  }
  const resultado = analisarRelacoes(entrada, { tipos, separador, codificacao, decimal, minimo });
  resultado.versao_descoberta = VERSAO_DESCOBERTA;
  resultado.descoberta = { limiar_abs_r: limiarR, cobertura_minima: coberturaMinima, minimo_pares: minimo,
    criterios_ordenacao: [...CRITERIOS_ORDEM],
    definicao_cobertura: 'pares_utilizados / registros_candidatos_incluindo_estrutura_invalida',
    limites: ['Ordenação indica magnitude de associação linear, não importância ou causalidade.',
      'Muitos pares aumentam a chance de associações elevadas por acaso; sem correção inferencial.',
      'Possível redundância linear não demonstra equivalência ou autoriza eliminar colunas.',
      'Cobertura não elimina viés de exclusão, influência de extremos ou duplicatas.'] };
  resultado.relacoes.forEach((rel, indice) => {
    const n = rel.amostra.utilizados, candidatos = rel.amostra.candidatos;
    const cobertura = candidatos ? n / candidatos : null;
    const calculada = rel.estado === 'calculada' && rel.coeficiente !== null;
    const condicoes = {
      coeficiente_calculado: calculada,
      magnitude_suficiente: calculada ? Math.abs(rel.coeficiente) >= limiarR : null,
      cobertura_suficiente: cobertura !== null ? cobertura >= coberturaMinima : null,
      amostra_suficiente: n >= minimo,
    };
    const status = calculada ? (Object.values(condicoes).every((v) => v === true)
      ? 'potencial_redundancia_linear' : 'criterios_nao_atendidos') : 'nao_avaliavel';
    rel.ordem_original = indice + 1;
    rel.redundancia_linear = { estado: status, coeficiente: rel.coeficiente,
      sinal: calculada ? (rel.coeficiente > 0 ? 'positivo' : rel.coeficiente < 0 ? 'negativo' : 'zero') : null,
      pares_utilizados: n, candidatos, cobertura, limiares: { abs_r: limiarR, cobertura: coberturaMinima, minimo_pares: minimo },
      condicoes, explicacao: 'Sinalização operacional exploratória; não comprova equivalência entre variáveis.' };
  });
  const chave = (r) => (r.estado === 'calculada' && r.coeficiente !== null
    ? [0, -Math.abs(r.coeficiente), -r.amostra.utilizados, r.ordem_original] : [1, 0, 0, r.ordem_original]);
  resultado.relacoes.sort((x, y) => {
    const a = chave(x), b = chave(y);
    for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  });
  resultado.relacoes.forEach((r, i) => { r.posicao = i + 1; });
  return resultado;
}

/** CSV de achados, como relatorio.exportar_csv. */
export const CAMPOS_ACHADOS = ['id', 'tipo', 'classificacao', 'coluna', 'metodo', 'explicacao',
  'parametros', 'referencia', 'evidencias', 'entrada_sha256', 'versao'];

export function linhasAchados(relatorio) {
  return relatorio.achados.map((a) => ({
    id: a.id, tipo: a.tipo, classificacao: a.classificacao, coluna: a.coluna ?? '', metodo: a.metodo,
    explicacao: a.explicacao, parametros: JSON.stringify(a.parametros), referencia: JSON.stringify(a.referencia),
    evidencias: JSON.stringify(a.evidencias), entrada_sha256: relatorio.entrada.sha256, versao: relatorio.versao,
  }));
}
