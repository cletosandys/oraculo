// Armazenamento local (IndexedDB): verificações salvas e suas linhas.
// Tudo fica no próprio aparelho; nada é enviado a servidores do Oráculo.

const NOME = 'oraculo', VERSAO_BD = 1;
let bd = null;

function abrir() {
  if (bd) return Promise.resolve(bd);
  return new Promise((ok, falha) => {
    const pedido = indexedDB.open(NOME, VERSAO_BD);
    pedido.onupgradeneeded = () => {
      const b = pedido.result;
      if (!b.objectStoreNames.contains('trabalhos')) b.createObjectStore('trabalhos', { keyPath: 'id', autoIncrement: true });
      if (!b.objectStoreNames.contains('linhas')) {
        const s = b.createObjectStore('linhas', { keyPath: ['trabalho', 'chave'] });
        s.createIndex('trabalho', 'trabalho');
      }
    };
    pedido.onsuccess = () => { bd = pedido.result; ok(bd); };
    pedido.onerror = () => falha(pedido.error);
  });
}

function transacao(lojas, modo, acao) {
  return abrir().then((b) => new Promise((ok, falha) => {
    const t = b.transaction(lojas, modo);
    let resultado;
    Promise.resolve(acao(t)).then((r) => { resultado = r; });
    t.oncomplete = () => ok(resultado);
    t.onerror = () => falha(t.error);
    t.onabort = () => falha(t.error || new Error('Transação cancelada'));
  }));
}

const pedir = (req) => new Promise((ok, falha) => { req.onsuccess = () => ok(req.result); req.onerror = () => falha(req.error); });

export async function criarTrabalho(trabalho, linhas) {
  return transacao(['trabalhos', 'linhas'], 'readwrite', async (t) => {
    const id = await pedir(t.objectStore('trabalhos').add(trabalho));
    const loja = t.objectStore('linhas');
    for (const l of linhas) { l.trabalho = id; loja.put(l); }
    return id;
  });
}

export const salvarTrabalho = (trabalho) => transacao(['trabalhos'], 'readwrite', (t) => { t.objectStore('trabalhos').put(trabalho); });
export const salvarLinha = (linha) => transacao(['linhas'], 'readwrite', (t) => { t.objectStore('linhas').put(linha); });

export const listarTrabalhos = () => transacao(['trabalhos'], 'readonly', (t) => pedir(t.objectStore('trabalhos').getAll()));
export const obterTrabalho = (id) => transacao(['trabalhos'], 'readonly', (t) => pedir(t.objectStore('trabalhos').get(id)));
export const linhasDoTrabalho = (id) => transacao(['linhas'], 'readonly',
  (t) => pedir(t.objectStore('linhas').index('trabalho').getAll(IDBKeyRange.only(id))));

export function excluirTrabalho(id) {
  return transacao(['trabalhos', 'linhas'], 'readwrite', (t) => {
    t.objectStore('trabalhos').delete(id);
    t.objectStore('linhas').delete(IDBKeyRange.bound([id, ''], [id, '￿']));
  });
}

/** Pede ao navegador para não apagar os dados quando faltar espaço. */
export async function pedirPersistencia() {
  try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; }
  catch { return false; }
}
