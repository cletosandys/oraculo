// Leitor e gravador de CSV com o mesmo comportamento do módulo csv do Python
// (dialeto padrão: aspas ", aspas duplicadas, sem espaços iniciais ignorados).

export class ErroCSV extends Error {}

const FIM = Symbol('fim-de-linha');

/**
 * Lê um texto e devolve {linhas: [{campos, inicio, fim}]}.
 * inicio/fim são números de linha física (1 = primeira linha do texto),
 * como reader.line_num no Python. Com strict, aspas malformadas são erro.
 */
export function lerRegistros(texto, { separador = ',', strict = true } = {}) {
  if (typeof separador !== 'string' || separador.length !== 1 || '\r\n"\0'.includes(separador)) {
    throw new ErroCSV('Separador deve ser um caractere, diferente de aspas, NUL ou quebra de linha.');
  }
  const fisicas = texto.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];
  const saida = [];
  let estado = 'INICIO_REGISTRO';
  let campos = [], campo = '', numLinha = 0, inicio = 1;

  const salvar = () => { campos.push(campo); campo = ''; };
  const quebra = (c) => c === '\n' || c === '\r';

  const processar = (c) => {
    switch (estado) {
      case 'INICIO_REGISTRO':
        if (c === FIM) return;
        if (quebra(c)) { estado = 'COME_CRNL'; return; }
        estado = 'INICIO_CAMPO';
      // segue para INICIO_CAMPO
      case 'INICIO_CAMPO':
        if (c === FIM || quebra(c)) { salvar(); estado = c === FIM ? 'INICIO_REGISTRO' : 'COME_CRNL'; }
        else if (c === '"') estado = 'ENTRE_ASPAS';
        else if (c === separador) salvar();
        else { campo += c; estado = 'NO_CAMPO'; }
        return;
      case 'NO_CAMPO':
        if (c === FIM || quebra(c)) { salvar(); estado = c === FIM ? 'INICIO_REGISTRO' : 'COME_CRNL'; }
        else if (c === separador) { salvar(); estado = 'INICIO_CAMPO'; }
        else campo += c;
        return;
      case 'ENTRE_ASPAS':
        if (c === FIM) return;
        if (c === '"') estado = 'ASPAS_DENTRO';
        else campo += c;
        return;
      case 'ASPAS_DENTRO':
        if (c === '"') { campo += '"'; estado = 'ENTRE_ASPAS'; }
        else if (c === separador) { salvar(); estado = 'INICIO_CAMPO'; }
        else if (c === FIM || quebra(c)) { salvar(); estado = c === FIM ? 'INICIO_REGISTRO' : 'COME_CRNL'; }
        else if (!strict) { campo += c; estado = 'NO_CAMPO'; }
        else throw new ErroCSV(`CSV malformado próximo à linha ${numLinha}: '${separador}' esperado depois de '"'`);
        return;
      case 'COME_CRNL':
        if (quebra(c)) return;
        if (c === FIM) { estado = 'INICIO_REGISTRO'; return; }
        throw new ErroCSV(`CSV malformado próximo à linha ${numLinha}: quebra de linha em campo sem aspas`);
    }
  };

  for (const linha of fisicas) {
    if (estado === 'INICIO_REGISTRO') inicio = numLinha + 1;
    numLinha++;
    for (const c of linha) processar(c);
    processar(FIM);
    if (estado === 'INICIO_REGISTRO') {
      saida.push({ campos, inicio, fim: numLinha });
      campos = [];
    }
  }
  if (estado !== 'INICIO_REGISTRO') {
    if (strict || estado !== 'ENTRE_ASPAS') {
      throw new ErroCSV(`CSV malformado próximo à linha ${numLinha}: fim inesperado dos dados`);
    }
    salvar();
    saida.push({ campos, inicio, fim: numLinha });
  }
  return saida;
}

/** Decodifica bytes como o Python: 'utf-8-sig' remove BOM; erros são fatais. */
export function decodificar(bytes, codificacao = 'utf-8-sig') {
  const mapa = { 'utf-8-sig': 'utf-8', 'utf-8': 'utf-8', cp1252: 'windows-1252', 'windows-1252': 'windows-1252', 'latin-1': 'iso-8859-1' };
  const rotulo = mapa[codificacao.toLowerCase()];
  if (!rotulo) throw new ErroCSV(`Codificação desconhecida: ${codificacao}`);
  try {
    return new TextDecoder(rotulo, { fatal: true, ignoreBOM: codificacao.toLowerCase() === 'utf-8' }).decode(bytes);
  } catch {
    throw new ErroCSV(`Não foi possível ler o arquivo como ${codificacao}. Tente outra codificação (ex.: Windows-1252).`);
  }
}

/** Protege células que planilhas interpretariam como fórmula. */
export function proteger(valor) {
  return typeof valor === 'string' && /^\s*[=+\-@]/.test(valor) ? "'" + valor : valor;
}

function celula(valor, separador) {
  const t = valor === null || valor === undefined ? '' : String(valor);
  return /["\r\n]/.test(t) || t.includes(separador) ? '"' + t.replace(/"/g, '""') + '"' : t;
}

/** CSV UTF-8 com BOM, fim de linha \r\n (como csv.writer), fórmulas protegidas. */
export function gerarCSV(campos, linhas, { separador = ',' } = {}) {
  const partes = [campos.map((c) => celula(c, separador)).join(separador)];
  for (const l of linhas) {
    partes.push(campos.map((c) => celula(proteger(l[c]), separador)).join(separador));
  }
  return '﻿' + partes.join('\r\n') + '\r\n';
}
