// Funções numéricas equivalentes às do Python (math.fsum, statistics.median,
// statistics.quantiles method='inclusive') para reproduzir o Oráculo original.

/** Soma exata (algoritmo de Shewchuk, como math.fsum do Python). */
export function fsum(valores) {
  const parciais = [];
  for (let x of valores) {
    let i = 0;
    for (let y of parciais) {
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x];
      const hi = x + y;
      const lo = y - (hi - x);
      if (lo) parciais[i++] = lo;
      x = hi;
    }
    parciais.length = i;
    parciais.push(x);
  }
  let n = parciais.length;
  if (n === 0) return 0;
  let hi = parciais[--n];
  let lo = 0;
  while (n > 0) {
    const x = hi;
    const y = parciais[--n];
    hi = x + y;
    const yr = hi - x;
    lo = y - yr;
    if (lo) break;
  }
  // Arredondamento meio-par, como no CPython.
  if (n > 0 && ((lo < 0 && parciais[n - 1] < 0) || (lo > 0 && parciais[n - 1] > 0))) {
    const y = lo * 2;
    const x = hi + y;
    const yr = x - hi;
    if (y === yr) hi = x;
  }
  return hi;
}

const crescente = (a, b) => a - b;

/** max/min por laço (o operador ... estoura a pilha em listas enormes). */
export function maior(valores) {
  let m = -Infinity;
  for (const v of valores) if (v > m) m = v;
  return m;
}

export function menor(valores) {
  let m = Infinity;
  for (const v of valores) if (v < m) m = v;
  return m;
}

export function mediana(valores) {
  const d = [...valores].sort(crescente);
  const n = d.length;
  if (n === 0) throw new Error('mediana de amostra vazia');
  const meio = Math.floor(n / 2);
  return n % 2 ? d[meio] : (d[meio - 1] + d[meio]) / 2;
}

/** statistics.quantiles(dados, n=4, method='inclusive') → [q1, q2, q3]. */
export function quartisInclusivos(valores) {
  const d = [...valores].sort(crescente);
  const m = d.length - 1;
  const saida = [];
  for (let i = 1; i < 4; i++) {
    const j = Math.floor((i * m) / 4);
    const delta = i * m - j * 4;
    saida.push((d[j] * (4 - delta) + d[j + 1] * delta) / 4);
  }
  return saida;
}

/** perfil.mediana_finita: média de vizinhos do mesmo sinal sem overflow. */
export function medianaFinita(valores) {
  const d = [...valores].sort(crescente);
  const meio = Math.floor(d.length / 2);
  if (d.length % 2) return d[meio];
  const a = d[meio - 1], b = d[meio];
  return (a >= 0) === (b >= 0) ? a + (b - a) / 2 : (a + b) / 2;
}

const LITERAL_FLOAT = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?$/;
const ESPECIAL = /^[+-]?(?:inf|infinity|nan)$/i;

/** float(texto) do Python, aceitando também vírgula decimal quando pedido. */
export function numero(texto, decimal) {
  let t = texto.trim();
  if (decimal === ',') {
    if (t.includes('.')) throw new Error('Ponto não permitido com decimal vírgula');
    t = t.replace(/,/g, '.');
  }
  if (ESPECIAL.test(t)) throw new Error('Número não finito');
  if (!LITERAL_FLOAT.test(t)) throw new Error('Número inválido');
  const v = Number(t.replace(/_/g, ''));
  if (!Number.isFinite(v)) throw new Error('Número não finito');
  return v;
}
