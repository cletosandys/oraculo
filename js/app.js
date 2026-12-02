// Interface do Oráculo (PWA). Liga os módulos de domínios, notas e planilhas.

import { decodificar, gerarCSV } from './csv.js';
import { configurarVocabulario, avaliarNome } from './notas.js';
import { normalizar, lerLista, carregarBootstrap, Consultor, verificar, SITUACOES, hoje, ErroVencimentos } from './vencimentos.js';
import * as bd from './armazenamento.js';
import { lerCSV, analisar, descobrirRelacoes, linhasAchados, CAMPOS_ACHADOS, VERSAO } from './analise.js';

const $ = (s) => document.querySelector(s);
const ROTULOS = { ...Object.fromEntries(Object.entries(SITUACOES).map(([k, v]) => [k, v.rotulo])),
  pendente: 'Na fila', nao_verificado: 'Não consultado' };
const ORDEM_SITUACOES = ['nao_registrado', 'pendente_exclusao', 'em_resgate', 'vencido', 'a_vencer', 'em_dia',
  'sem_data_expiracao', 'tld_sem_rdap', 'dominio_invalido', 'erro', 'pendente', 'nao_verificado'];
const fmt = new Intl.NumberFormat('pt-BR');

function el(tag, atributos = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(atributos)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat()) if (f !== null && f !== undefined && f !== false) e.append(f instanceof Node ? f : String(f));
  return e;
}

function mensagem(alvo, texto, tipo = '') {
  alvo.textContent = texto;
  alvo.className = 'mensagem ' + tipo;
}

function baixar(nome, conteudo, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = el('a', { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const carimbo = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');

// ================================================================== abas

function mostrarAba(nome) {
  for (const b of document.querySelectorAll('.abas button')) b.setAttribute('aria-selected', String(b.dataset.aba === nome));
  for (const s of document.querySelectorAll('.aba')) s.hidden = s.id !== 'aba-' + nome;
}
for (const b of document.querySelectorAll('.abas button')) b.addEventListener('click', () => mostrarAba(b.dataset.aba));

// ================================================================== instalação

let pedidoInstalacao = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedidoInstalacao = e; $('#instalar').hidden = false; });
$('#instalar').addEventListener('click', async () => {
  if (!pedidoInstalacao) return;
  pedidoInstalacao.prompt();
  await pedidoInstalacao.userChoice;
  pedidoInstalacao = null;
  $('#instalar').hidden = true;
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ================================================================== vocabulário

const vocabularioPronto = fetch('dados/vocabulario.json')
  .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
  .then((dados) => { configurarVocabulario(dados); return true; })
  .catch((e) => { console.error(e); return false; });

// ================================================================== domínios

let textoArquivoLista = null;
let atual = null;            // { trabalho, linhas: Map(chave → linha) }
let executando = null;       // { id, parar: bool }
let limiteVisiveis = 200;
let travaTela = null;

$('#data-referencia').value = hoje();

$('#arquivo-lista').addEventListener('change', async (e) => {
  const arquivo = e.target.files[0];
  if (!arquivo) return;
  const bytes = new Uint8Array(await arquivo.arrayBuffer());
  try { textoArquivoLista = decodificar(bytes, 'utf-8-sig'); }
  catch { textoArquivoLista = decodificar(bytes, 'cp1252'); }
  if (textoArquivoLista.split('\n', 1)[0].includes(';') && !textoArquivoLista.split('\n', 1)[0].includes(',')) $('#separador-lista').value = ';';
  $('#lista').value = '';
  $('#info-lista').textContent = `${arquivo.name} (${fmt.format(Math.round(arquivo.size / 1024))} KB)`;
  if (!$('#nome-trabalho').value) $('#nome-trabalho').value = arquivo.name.replace(/\.[^.]+$/, '');
  e.target.value = '';
});
$('#lista').addEventListener('input', () => { if ($('#lista').value.trim()) { textoArquivoLista = null; $('#info-lista').textContent = ''; } });

function dadosNota(dominio) {
  const n = dominio ? avaliarNome(dominio) : null;
  return n ? { nota: n.total, linguistica: n.linguistica, comercial: n.comercial, categoria: n.categoria,
    partes: n.partes.join(' | '), motivos: n.motivos.join(' | ') }
    : { nota: null, linguistica: null, comercial: null, categoria: '', partes: '', motivos: '' };
}

$('#iniciar').addEventListener('click', async () => {
  const msg = $('#msg-nova');
  try {
    const texto = textoArquivoLista ?? $('#lista').value;
    if (!texto.trim()) throw new ErroVencimentos('Cole alguns domínios ou abra um arquivo.');
    const janela = Number($('#janela').value);
    const intervalo = Number($('#intervalo').value);
    const dataRef = $('#data-referencia').value || hoje();
    if (!Number.isInteger(janela) || janela < 0) throw new ErroVencimentos('Dias deve ser um número inteiro ≥ 0.');
    if (!(intervalo >= 0.5)) throw new ErroVencimentos('O intervalo mínimo é 0,5 s, para não sobrecarregar os servidores.');
    if (!(await vocabularioPronto)) throw new ErroVencimentos('Não foi possível carregar o vocabulário das notas. Recarregue a página.');
    const itens = lerLista(texto, textoArquivoLista ? $('#separador-lista').value : ',');
    const consultar = $('#verificar-registro').checked;
    const linhas = itens.map(([bruto, dominio], i) => ({
      chave: dominio || bruto, ordem: i, dominio: dominio || bruto,
      situacao: !dominio ? 'dominio_invalido' : consultar ? 'pendente' : 'nao_verificado',
      dias_para_vencer: '', expiracao: '', registro: '', ultima_alteracao: '', status_rdap: '',
      servidor_rdap: '', data_referencia: consultar ? dataRef : '', detalhe: '', versao: '', ...dadosNota(dominio),
    }));
    const trabalho = { nome: $('#nome-trabalho').value.trim() || `Verificação ${new Date().toLocaleString('pt-BR')}`,
      criado: new Date().toISOString(), dataReferencia: dataRef, janela, intervalo, consultar,
      total: linhas.length, estado: consultar ? 'pausado' : 'concluido' };
    mensagem(msg, `Salvando ${fmt.format(linhas.length)} domínios…`);
    await bd.pedirPersistencia();
    const id = await bd.criarTrabalho(trabalho, linhas);
    mensagem(msg, '');
    $('#lista').value = ''; textoArquivoLista = null; $('#info-lista').textContent = ''; $('#nome-trabalho').value = '';
    await abrirTrabalho(id);
    if (consultar) executar(id);
  } catch (e) {
    mensagem(msg, e.message || String(e), 'erro');
  }
});

async function listarSalvos() {
  const lista = $('#salvos');
  const trabalhos = (await bd.listarTrabalhos()).sort((a, b) => b.id - a.id);
  lista.replaceChildren();
  if (!trabalhos.length) { lista.append(el('li', { class: 'vazio' }, 'Nenhuma verificação ainda.')); return; }
  for (const t of trabalhos) {
    const rodando = executando && executando.id === t.id;
    const estado = rodando ? 'verificando…' : t.estado === 'concluido' ? 'concluída' : 'pausada';
    lista.append(el('li', {},
      el('div', { class: 'info' }, el('strong', {}, t.nome),
        el('span', { class: 'dica' }, `${fmt.format(t.total)} domínios · ${estado} · ${new Date(t.criado).toLocaleDateString('pt-BR')}`)),
      el('div', { class: 'linha' },
        el('button', { class: 'botao secundario pequeno', onclick: () => abrirTrabalho(t.id) }, 'Abrir'),
        t.estado !== 'concluido' && !rodando ? el('button', { class: 'botao secundario pequeno',
          onclick: async () => { await abrirTrabalho(t.id); executar(t.id); } }, 'Continuar') : null,
        el('button', { class: 'botao secundario pequeno perigo', onclick: () => excluir(t) }, 'Excluir'))));
  }
}

async function excluir(t) {
  if (!confirm(`Excluir “${t.nome}” e todos os resultados? Isso não pode ser desfeito.`)) return;
  if (executando && executando.id === t.id) executando.parar = true;
  await bd.excluirTrabalho(t.id);
  if (atual && atual.trabalho.id === t.id) { atual = null; $('#cartao-resultado').hidden = true; }
  listarSalvos();
}

async function abrirTrabalho(id) {
  const trabalho = await bd.obterTrabalho(id);
  if (!trabalho) return;
  const emAndamento = executando && executando.id === id && executando.linhas;
  const linhas = emAndamento ? executando.linhas : new Map((await bd.linhasDoTrabalho(id)).map((l) => [l.chave, l]));
  atual = { trabalho: emAndamento ? executando.trabalho : trabalho, linhas };
  limiteVisiveis = 200;
  $('#cartao-resultado').hidden = false;
  $('#titulo-resultado').textContent = trabalho.nome;
  atualizarControles();
  desenharResultado();
  listarSalvos();
  $('#cartao-resultado').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function atualizarControles() {
  if (!atual) return;
  const t = atual.trabalho;
  const rodando = executando && executando.id === t.id;
  $('#pausar').hidden = !rodando;
  $('#continuar').hidden = rodando || t.estado === 'concluido' || !t.consultar;
  const pendentes = [...atual.linhas.values()].filter((l) => l.situacao === 'pendente' || l.situacao === 'erro').length;
  const feitos = t.total - pendentes;
  const prog = $('#progresso');
  prog.hidden = !t.consultar;
  $('#barra').style.width = (t.total ? (100 * feitos) / t.total : 100) + '%';
  let texto = `${fmt.format(feitos)} de ${fmt.format(t.total)} verificados`;
  if (rodando && pendentes) {
    const minutos = Math.ceil((pendentes * t.intervalo) / 60);
    texto += ` · faltam cerca de ${minutos >= 60 ? `${Math.floor(minutos / 60)} h ${minutos % 60} min` : `${minutos} min`}`;
  } else if (!rodando && pendentes && t.consultar) texto += ' · pausada';
  if (t.consultar) texto += ` · referência ${t.dataReferencia.split('-').reverse().join('/')}`;
  $('#texto-progresso').textContent = texto;
}

$('#pausar').addEventListener('click', () => { if (executando) executando.parar = true; });
$('#continuar').addEventListener('click', () => { if (atual) executar(atual.trabalho.id); });

async function manterTelaLigada(ligar) {
  try {
    if (ligar && 'wakeLock' in navigator && !travaTela) {
      travaTela = await navigator.wakeLock.request('screen');
      travaTela.addEventListener('release', () => { travaTela = null; });
    } else if (!ligar && travaTela) { await travaTela.release(); travaTela = null; }
  } catch { /* sem suporte ou negado: segue sem manter a tela ligada */ }
}
document.addEventListener('visibilitychange', () => { if (executando && document.visibilityState === 'visible') manterTelaLigada(true); });

let bootstrapCache = null;

async function executar(id) {
  if (executando) {
    if (executando.id === id) return;
    alert('Já há uma verificação em andamento. Pause-a antes de continuar outra.');
    return;
  }
  const trabalho = await bd.obterTrabalho(id);
  const controle = { id, parar: false };
  executando = controle;
  trabalho.estado = 'executando';
  await bd.salvarTrabalho(trabalho);
  if (atual && atual.trabalho.id === id) atual.trabalho = trabalho;
  atualizarControles(); listarSalvos();
  manterTelaLigada(true);
  try {
    if (!bootstrapCache) bootstrapCache = await carregarBootstrap();
    const consultor = new Consultor(bootstrapCache, { intervalo: trabalho.intervalo });
    const linhas = atual && atual.trabalho.id === id ? atual.linhas : new Map((await bd.linhasDoTrabalho(id)).map((l) => [l.chave, l]));
    Object.assign(controle, { linhas, trabalho });
    const fila = [...linhas.values()].filter((l) => l.situacao === 'pendente' || l.situacao === 'erro').sort((a, b) => a.ordem - b.ordem);
    let ultimoDesenho = 0;
    for (const linha of fila) {
      if (controle.parar) break;
      const resultado = await verificar(linha.dominio, normalizar(linha.dominio), consultor, trabalho.dataReferencia, trabalho.janela);
      if (controle.parar && !(await bd.obterTrabalho(id))) break;   // excluído durante a consulta
      Object.assign(linha, resultado, { dominio: linha.dominio });
      await bd.salvarLinha(linha);
      if (atual && atual.trabalho.id === id && performance.now() - ultimoDesenho > 800) {
        ultimoDesenho = performance.now();
        atualizarControles(); desenharResultado(true);
      }
    }
    const restantes = [...linhas.values()].filter((l) => l.situacao === 'pendente' || l.situacao === 'erro').length;
    trabalho.estado = restantes && controle.parar ? 'pausado' : 'concluido';
    if (await bd.obterTrabalho(id)) await bd.salvarTrabalho(trabalho);
    if (!controle.parar && restantes) {
      mensagem($('#msg-nova'), `${fmt.format(restantes)} domínios deram erro. Toque em “Continuar” para tentar de novo.`, 'erro');
      trabalho.estado = 'pausado';
      await bd.salvarTrabalho(trabalho);
    }
  } catch (e) {
    trabalho.estado = 'pausado';
    if (await bd.obterTrabalho(id)) await bd.salvarTrabalho(trabalho);
    mensagem($('#msg-nova'), `Não foi possível consultar: ${e.message}. Verifique a internet e toque em “Continuar”.`, 'erro');
  } finally {
    executando = null;
    manterTelaLigada(false);
    if (atual && atual.trabalho.id === id) { atual.trabalho = trabalho; atualizarControles(); desenharResultado(true); }
    listarSalvos();
  }
}

// ---------------------------------------------------------------- filtros e tabela

const filtroSituacao = $('#f-situacao');
for (const s of ORDEM_SITUACOES) filtroSituacao.append(el('option', { value: s }, ROTULOS[s]));
for (const id of ['#f-contem', '#f-nao-contem', '#f-situacao', '#f-categoria', '#f-nota', '#f-ordem']) {
  $(id).addEventListener('input', () => { limiteVisiveis = 200; desenharResultado(); });
}

const termos = (texto) => texto.toLowerCase().split(/[,\s]+/).map((t) => t.trim()).filter(Boolean);

function linhasFiltradas() {
  if (!atual) return [];
  const contem = termos($('#f-contem').value), naoContem = termos($('#f-nao-contem').value);
  const situacao = $('#f-situacao').value, categoria = $('#f-categoria').value;
  const notaMin = $('#f-nota').value === '' ? null : Number($('#f-nota').value);
  const lista = [...atual.linhas.values()].filter((l) => {
    if (situacao && l.situacao !== situacao) return false;
    if (categoria === '-' ? l.nota !== null : categoria && l.categoria !== categoria) return false;
    if (notaMin !== null && (l.nota === null || l.nota < notaMin)) return false;
    if (contem.length && !contem.some((t) => l.dominio.includes(t))) return false;
    if (naoContem.some((t) => l.dominio.includes(t))) return false;
    return true;
  });
  const ordem = $('#f-ordem').value;
  const nome = (l) => l.dominio.split('.')[0].length;
  const porNota = (a, b) => ((b.nota ?? -Infinity) - (a.nota ?? -Infinity)) || ((b.comercial ?? 0) - (a.comercial ?? 0))
    || ((b.linguistica ?? 0) - (a.linguistica ?? 0)) || (a.dominio < b.dominio ? -1 : 1);
  const dias = (l) => (l.dias_para_vencer === '' ? Infinity : l.dias_para_vencer);
  const comparar = { nota: porNota, dias: (a, b) => dias(a) - dias(b) || porNota(a, b),
    dominio: (a, b) => (a.dominio < b.dominio ? -1 : 1), tamanho: (a, b) => nome(a) - nome(b) || porNota(a, b),
    arquivo: (a, b) => a.ordem - b.ordem }[ordem];
  return lista.sort(comparar);
}

function desenharContadores() {
  const cont = {};
  for (const l of atual.linhas.values()) cont[l.situacao] = (cont[l.situacao] || 0) + 1;
  const alvo = $('#contadores');
  alvo.replaceChildren();
  for (const s of ORDEM_SITUACOES) {
    if (!cont[s]) continue;
    alvo.append(el('button', { class: 'chip', 'aria-pressed': String(filtroSituacao.value === s),
      onclick: () => { filtroSituacao.value = filtroSituacao.value === s ? '' : s; limiteVisiveis = 200; desenharResultado(); } },
    `${ROTULOS[s]} `, el('b', {}, fmt.format(cont[s]))));
  }
}

function desenharResultado(silencioso = false) {
  if (!atual) return;
  desenharContadores();
  const lista = linhasFiltradas();
  $('#resumo-filtro').textContent = `${fmt.format(lista.length)} de ${fmt.format(atual.linhas.size)} domínios no filtro atual.`;
  const corpo = $('#tabela-dominios tbody');
  const visiveis = lista.slice(0, limiteVisiveis);
  corpo.replaceChildren(...visiveis.map((l) => el('tr', {},
    el('td', { class: 'dominio' }, l.dominio),
    el('td', {}, el('span', { class: 'selo s-' + l.situacao, title: SITUACOES[l.situacao]?.texto || '' }, ROTULOS[l.situacao] || l.situacao)),
    el('td', { class: 'num' }, l.dias_para_vencer === '' ? '' : fmt.format(l.dias_para_vencer)),
    el('td', {}, l.expiracao ? l.expiracao.split('-').reverse().join('/') : ''),
    el('td', { class: 'num' }, l.nota ?? ''),
    el('td', {}, l.categoria),
    el('td', { title: l.motivos }, l.partes))));
  $('#mais').hidden = lista.length <= limiteVisiveis;
  if (!silencioso) atualizarControles();
}

$('#mais').addEventListener('click', () => { limiteVisiveis += 500; desenharResultado(); });

const CAMPOS_EXPORTACAO = ['dominio', 'situacao', 'dias_para_vencer', 'expiracao', 'registro', 'ultima_alteracao',
  'status_rdap', 'nota', 'linguistica', 'comercial', 'categoria', 'partes', 'motivos', 'servidor_rdap',
  'data_referencia', 'detalhe', 'versao'];

function exportarDominios(linhas, sufixo) {
  const nome = (atual.trabalho.nome || 'verificacao').normalize('NFD').replace(/[^\w-]+/g, '_').slice(0, 40);
  baixar(`oraculo_${nome}_${sufixo}_${carimbo()}.csv`, gerarCSV(CAMPOS_EXPORTACAO, linhas), 'text/csv;charset=utf-8');
}
$('#exportar-filtro').addEventListener('click', () => atual && exportarDominios(linhasFiltradas(), 'filtro'));
$('#exportar-tudo').addEventListener('click', () => atual && exportarDominios([...atual.linhas.values()].sort((a, b) => a.ordem - b.ordem), 'tudo'));

// Ao abrir o app, verificações que estavam rodando ficam pausadas.
(async () => {
  for (const t of await bd.listarTrabalhos()) {
    if (t.estado === 'executando') { t.estado = 'pausado'; await bd.salvarTrabalho(t); }
  }
  listarSalvos();
})();

// ================================================================== planilhas

let bytesCSV = null, nomeCSV = '', entradaCSV = null, ultimoRelatorio = null;

const lerOpcoesCSV = () => ({ separador: $('#separador-csv').value, decimal: $('#decimal-csv').value, codificacao: $('#codificacao-csv').value });

async function prepararCSV() {
  const msg = $('#msg-csv');
  entradaCSV = null;
  $('#analisar').disabled = true;
  $('#colunas-csv').hidden = true;
  if (!bytesCSV) return;
  try {
    const { separador, codificacao } = lerOpcoesCSV();
    entradaCSV = await lerCSV(bytesCSV, separador, codificacao);
    const lista = $('#lista-colunas');
    lista.replaceChildren(...entradaCSV.colunas.map((c) => el('label', {}, el('input', { type: 'checkbox', value: c }), c)));
    $('#colunas-csv').hidden = false;
    $('#analisar').disabled = false;
    mensagem(msg, `${fmt.format(entradaCSV.total_registros)} registros e ${entradaCSV.colunas.length} colunas lidos.`, 'ok');
    if (entradaCSV.colunas.length === 1 && separador === ',') mensagem(msg, 'Só 1 coluna encontrada: o separador talvez seja “;”.', 'erro');
  } catch (e) {
    mensagem(msg, e.message, 'erro');
  }
}

$('#arquivo-csv').addEventListener('change', async (e) => {
  const arquivo = e.target.files[0];
  if (!arquivo) return;
  bytesCSV = new Uint8Array(await arquivo.arrayBuffer());
  nomeCSV = arquivo.name;
  $('#info-csv').textContent = `${arquivo.name} (${fmt.format(Math.round(arquivo.size / 1024))} KB)`;
  const primeira = new TextDecoder('utf-8').decode(bytesCSV.slice(0, 4000)).split(/\r?\n/, 1)[0];
  if ((primeira.match(/;/g) || []).length > (primeira.match(/,/g) || []).length) {
    $('#separador-csv').value = ';';
    $('#decimal-csv').value = ',';
  }
  $('#resultado-csv').hidden = true;
  e.target.value = '';
  prepararCSV();
});
for (const id of ['#separador-csv', '#codificacao-csv']) $(id).addEventListener('change', prepararCSV);

$('#sugerir-numericas').addEventListener('click', () => {
  if (!entradaCSV) return;
  const decimal = $('#decimal-csv').value;
  const padrao = decimal === ',' ? /^\s*[+-]?(\d+(,\d*)?|,\d+)([eE][+-]?\d+)?\s*$/ : /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/;
  for (const caixa of document.querySelectorAll('#lista-colunas input')) {
    const valores = entradaCSV.registros.map((r) => r.valores[caixa.value]).filter((v) => v.trim());
    const numericos = valores.filter((v) => padrao.test(v)).length;
    caixa.checked = valores.length > 0 && numericos / valores.length >= 0.9;
  }
});

$('#analisar').addEventListener('click', async () => {
  const msg = $('#msg-csv');
  if (!entradaCSV) return;
  try {
    const { separador, decimal, codificacao } = lerOpcoesCSV();
    const tipos = {};
    for (const caixa of document.querySelectorAll('#lista-colunas input:checked')) tipos[caixa.value] = 'numero';
    const fatorIqr = Number($('#p-iqr').value), limiteMad = Number($('#p-mad').value), minimo = Number($('#p-minimo').value);
    const limiarR = Number($('#p-r').value), coberturaMinima = Number($('#p-cobertura').value);
    mensagem(msg, 'Analisando…');
    await new Promise((ok) => setTimeout(ok, 30));
    const relatorio = analisar(entradaCSV, { tipos, separador, codificacao, decimal, fatorIqr, limiteMad, minimo });
    let relacoes = null;
    if (Object.keys(tipos).length >= 2) {
      relacoes = descobrirRelacoes(entradaCSV, { tipos, separador, codificacao, decimal, minimo: Math.max(3, minimo), limiarR, coberturaMinima });
    }
    ultimoRelatorio = { relatorio, relacoes };
    desenharRelatorio(relatorio, relacoes);
    mensagem(msg, 'Análise concluída.', 'ok');
  } catch (e) {
    mensagem(msg, e.message || String(e), 'erro');
  }
});

const numeroCurto = (v) => (v === null || v === undefined ? '—' : typeof v === 'number'
  ? v.toLocaleString('pt-BR', { maximumFractionDigits: 6 }) : String(v));
const origemTexto = (o) => (o ? `registro ${o.registro} (linha ${o.linha_inicio}${o.linha_fim !== o.linha_inicio ? `–${o.linha_fim}` : ''})` : '');

function desenharRelatorio(r, rel) {
  const alvo = $('#resultado-csv');
  alvo.hidden = false;
  const qualidade = r.achados.filter((a) => a.classificacao === 'qualidade');
  const anomalias = r.achados.filter((a) => a.classificacao === 'anomalia_estatistica');
  const resumo = el('div', { class: 'cartao' },
    el('h2', {}, `Resultado: ${nomeCSV}`),
    el('div', { class: 'resumo' },
      ...[['Registros', r.entrada.total_registros], ['Válidos', r.entrada.registros_validos], ['Excluídos', r.entrada.registros_excluidos],
        ['Colunas', r.entrada.colunas.length], ['Achados de qualidade', qualidade.length], ['Valores extremos', anomalias.length]]
        .map(([n, v]) => el('div', {}, el('b', {}, fmt.format(v)), el('span', {}, n)))),
    el('p', { class: 'hash' }, `SHA-256 do arquivo: ${r.entrada.sha256}`),
    r.avisos.length ? el('ul', { class: 'avisos' }, ...r.avisos.map((a) => el('li', {}, a))) : null,
    el('div', { class: 'linha acoes' },
      el('button', { class: 'botao secundario', onclick: exportarJSON }, 'Exportar relatório (JSON)'),
      el('button', { class: 'botao secundario', onclick: exportarAchados }, 'Exportar achados (CSV)')));

  const perfil = el('div', { class: 'cartao' }, el('h2', {}, 'Perfil das colunas'),
    el('div', { class: 'tabela-rolagem' }, el('table', { class: 'tabela' },
      el('thead', {}, el('tr', {}, ...['Coluna', 'Tipo', 'Preenchidos', 'Ausentes', 'Distintos', 'Mínimo', 'Mediana', 'Máximo']
        .map((h, i) => el('th', { class: i > 1 ? 'num' : '' }, h)))),
      el('tbody', {}, ...Object.entries(r.perfil).map(([c, p]) => el('tr', {},
        el('td', {}, c), el('td', {}, p.tipo === 'numero' ? 'número' : 'texto'),
        el('td', { class: 'num' }, fmt.format(p.preenchidos)), el('td', { class: 'num' }, fmt.format(p.ausentes)),
        el('td', { class: 'num' }, fmt.format(p.distintos)),
        el('td', { class: 'num' }, p.tipo === 'numero' ? numeroCurto(p.minimo) : ''),
        el('td', { class: 'num' }, p.tipo === 'numero' ? numeroCurto(p.mediana) : ''),
        el('td', { class: 'num' }, p.tipo === 'numero' ? numeroCurto(p.maximo) : '')))))));

  const NOMES = { estrutura: 'Linha com nº de colunas errado', ausencia: 'Células vazias', numero_invalido: 'Número inválido',
    duplicata: 'Registro duplicado', valor_extremo: 'Valor extremo' };
  const blocoAchados = (titulo, lista) => el('div', { class: 'cartao' }, el('h2', {}, `${titulo} (${fmt.format(lista.length)})`),
    lista.length ? null : el('p', { class: 'vazio' }, 'Nenhum.'),
    ...lista.slice(0, 300).map((a) => el('details', { class: 'achado' },
      el('summary', {}, el('span', { class: 'tipo' }, `${NOMES[a.tipo] || a.tipo}${a.metodo === 'iqr' || a.metodo === 'mad' ? ` (${a.metodo.toUpperCase()})` : ''}`),
        a.coluna ? ` · ${a.coluna}` : '', ` · ${fmt.format(a.evidencias.length)} ocorrência(s)`),
      el('p', { class: 'dica' }, a.explicacao),
      el('ul', {}, ...a.evidencias.slice(0, 50).map((ev) => el('li', {},
        origemTexto(ev.origem),
        ev.valor_original !== undefined ? `: ${ev.valor_original}` : ev.valor !== undefined ? `: ${ev.valor}` : '',
        a.tipo === 'duplicata' ? ` (igual ao ${origemTexto(a.referencia.primeira_origem)})` : '',
        a.tipo === 'estrutura' ? ` (esperadas ${ev.esperado} colunas, encontradas ${ev.observado})` : '')),
      a.evidencias.length > 50 ? el('li', { class: 'dica' }, `… e mais ${fmt.format(a.evidencias.length - 50)} (veja na exportação)`) : null))),
    lista.length > 300 ? el('p', { class: 'dica' }, `Mostrando 300 de ${fmt.format(lista.length)}. A exportação traz todos.`) : null);

  let blocoRelacoes = null;
  if (rel) {
    const ESTADOS = { potencial_redundancia_linear: 'possível redundância', criterios_nao_atendidos: '—', nao_avaliavel: 'não avaliável' };
    blocoRelacoes = el('div', { class: 'cartao' }, el('h2', {}, 'Relações entre colunas numéricas (Pearson)'),
      el('p', { class: 'dica' }, 'Associação linear, ordenada pela força. Não indica causa.'),
      el('div', { class: 'tabela-rolagem' }, el('table', { class: 'tabela' },
        el('thead', {}, el('tr', {}, ...['#', 'Colunas', 'r', 'Pares', 'Cobertura', 'Situação'].map((h, i) => el('th', { class: [0, 2, 3, 4].includes(i) ? 'num' : '' }, h)))),
        el('tbody', {}, ...rel.relacoes.map((x) => el('tr', {},
          el('td', { class: 'num' }, x.posicao), el('td', {}, x.colunas.join(' × ')),
          el('td', { class: 'num' }, x.coeficiente === null ? '—' : x.coeficiente.toFixed(4)),
          el('td', { class: 'num' }, fmt.format(x.amostra.utilizados)),
          el('td', { class: 'num' }, x.redundancia_linear.cobertura === null ? '—' : (100 * x.redundancia_linear.cobertura).toFixed(1) + '%'),
          el('td', {}, x.estado === 'calculada' ? ESTADOS[x.redundancia_linear.estado] : (x.diagnosticos[0]?.mensagem || x.estado))))))));
  }
  alvo.replaceChildren(resumo, perfil, blocoAchados('Qualidade dos dados', qualidade), blocoAchados('Valores extremos', anomalias), blocoRelacoes || '');
  alvo.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const baseNome = () => nomeCSV.replace(/\.[^.]+$/, '').normalize('NFD').replace(/[^\w-]+/g, '_').slice(0, 40) || 'planilha';

function exportarJSON() {
  if (!ultimoRelatorio) return;
  const { relatorio, relacoes } = ultimoRelatorio;
  const conteudo = JSON.stringify(relacoes ? { ...relatorio, relacoes_descoberta: relacoes } : relatorio, null, 2) + '\n';
  baixar(`oraculo_${baseNome()}_relatorio_${carimbo()}.json`, conteudo, 'application/json');
}

function exportarAchados() {
  if (!ultimoRelatorio) return;
  baixar(`oraculo_${baseNome()}_achados_${carimbo()}.csv`, gerarCSV(CAMPOS_ACHADOS, linhasAchados(ultimoRelatorio.relatorio)), 'text/csv;charset=utf-8');
}

// ================================================================== sobre

$('#legenda-situacoes').append(...Object.values(SITUACOES).flatMap((s) => [el('dt', {}, s.rotulo), el('dd', {}, s.texto)]));
$('#versao').textContent = `Oráculo ${VERSAO} · funciona offline depois de instalado.`;
