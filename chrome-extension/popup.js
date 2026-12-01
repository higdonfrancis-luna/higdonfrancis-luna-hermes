// Hermes popup: saved personas (a friendly name plus an API key) and which
// one joins when you click "Bring in Hermes" in Meet.
//
// chrome.storage.sync holds:
//   personas:          [{ id, name, key }]
//   selectedPersonaId: id of the persona that joins
//
// Keys are only ever shown masked. To change a key, delete the persona and
// add it again.

const NAME_MAX = 40;
const MASK = '••••••••';

const els = {
  headerMark: document.getElementById('header-mark'),
  chevron: document.getElementById('select-chevron'),
  select: document.getElementById('persona-select'),
  list: document.getElementById('persona-list'),
  empty: document.getElementById('empty-state'),
  form: document.getElementById('add-form'),
  name: document.getElementById('add-name'),
  key: document.getElementById('add-key'),
  addError: document.getElementById('add-error'),
  version: document.getElementById('version'),
};

let personas = [];
let selectedId = null;
let renamingId = null;
let deletingId = null;

els.headerMark.append(HermesIcons.create('mark', 32));
els.chevron.append(HermesIcons.create('chevron'));
els.version.textContent = `Version ${chrome.runtime.getManifest().version}`;
els.select.addEventListener('change', onSelect);
els.form.addEventListener('submit', onAdd);
els.name.addEventListener('input', () => hideMessage(els.addError));
els.key.addEventListener('input', () => hideMessage(els.addError));
load();

async function load() {
  const data = await chrome.storage.sync.get(['personas', 'selectedPersonaId']);
  personas = Array.isArray(data.personas) ? data.personas : [];
  const saved = personas.find((p) => p.id === data.selectedPersonaId);
  selectedId = saved ? saved.id : personas.length ? personas[0].id : null;
  render();
}

async function save(nextPersonas, nextSelectedId) {
  await chrome.storage.sync.set({ personas: nextPersonas, selectedPersonaId: nextSelectedId });
  personas = nextPersonas;
  selectedId = nextSelectedId;
}

// ───────────── Rendering ─────────────

function render() {
  renderSelect();
  renderList();
}

function renderSelect() {
  if (personas.length) {
    els.select.replaceChildren(...personas.map((p) => new Option(p.name, p.id, false, p.id === selectedId)));
  } else {
    els.select.replaceChildren(new Option('Add a persona below', '', true, true));
  }
  els.select.disabled = personas.length === 0;
}

function renderList() {
  els.list.replaceChildren(...personas.map(personaRow));
  els.empty.hidden = personas.length > 0;
}

function personaRow(persona) {
  const row = element('li', 'persona');
  if (persona.id === renamingId) row.append(...renameRow(persona));
  else if (persona.id === deletingId) row.append(...deleteRow(persona));
  else row.append(...displayRow(persona));
  return row;
}

function displayRow(persona) {
  const main = element('div', 'persona-main');
  main.append(element('span', 'persona-name', persona.name), element('span', 'persona-key', maskKey(persona.key)));
  const actions = element('div', 'persona-actions');
  actions.append(
    iconButton('pencil', `Rename ${persona.name}`, () => startRename(persona.id)),
    iconButton('trash', `Delete ${persona.name}`, () => startDelete(persona.id)),
  );
  return [main, actions];
}

function renameRow(persona) {
  const input = element('input', 'input');
  input.type = 'text';
  input.value = persona.name;
  input.maxLength = NAME_MAX;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Persona name');
  const error = messageElement();
  const commit = () => commitRename(persona.id, input.value, error);
  input.addEventListener('input', () => hideMessage(error));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelRowAction();
    }
  });
  const actions = element('div', 'persona-actions');
  actions.append(iconButton('check', 'Save name', commit), iconButton('close', 'Cancel', cancelRowAction));
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
  return [input, actions, error];
}

function deleteRow(persona) {
  const main = element('div', 'persona-main');
  main.append(
    element('span', 'confirm-text', `Delete ${persona.name}?`),
    element('span', 'persona-key', 'The key is deleted too.'),
  );
  const error = messageElement();
  const cancel = textButton('Cancel', 'button small', cancelRowAction);
  const actions = element('div', 'persona-actions');
  actions.append(textButton('Delete', 'button small accent', () => commitDelete(persona.id, error)), cancel);
  requestAnimationFrame(() => cancel.focus());
  return [main, actions, error];
}

// ───────────── Actions ─────────────

function startRename(id) {
  renamingId = id;
  deletingId = null;
  renderList();
}

function startDelete(id) {
  deletingId = id;
  renamingId = null;
  renderList();
}

function cancelRowAction() {
  renamingId = null;
  deletingId = null;
  renderList();
}

async function onSelect() {
  try {
    await save(personas, els.select.value);
  } catch {
    els.select.value = selectedId;
  }
}

async function onAdd(event) {
  event.preventDefault();
  const name = els.name.value.trim();
  const key = els.key.value.trim();
  const problem = nameProblem(name, null) || keyProblem(key);
  if (problem) {
    showMessage(els.addError, problem);
    return;
  }
  const persona = { id: crypto.randomUUID(), name, key };
  try {
    await save([...personas, persona], selectedId || persona.id);
  } catch {
    showMessage(els.addError, 'Couldn’t save. Try again.');
    return;
  }
  els.form.reset();
  hideMessage(els.addError);
  render();
}

async function commitRename(id, rawName, error) {
  const name = rawName.trim();
  const problem = nameProblem(name, id);
  if (problem) {
    showMessage(error, problem);
    return;
  }
  try {
    await save(personas.map((p) => (p.id === id ? { ...p, name } : p)), selectedId);
  } catch {
    showMessage(error, 'Couldn’t save. Try again.');
    return;
  }
  renamingId = null;
  render();
}

async function commitDelete(id, error) {
  const remaining = personas.filter((p) => p.id !== id);
  const nextSelected = id === selectedId ? (remaining.length ? remaining[0].id : null) : selectedId;
  try {
    await save(remaining, nextSelected);
  } catch {
    showMessage(error, 'Couldn’t delete. Try again.');
    return;
  }
  deletingId = null;
  render();
}

// ───────────── Validation ─────────────

function nameProblem(name, exceptId) {
  if (!name) return 'Give the persona a name.';
  const taken = personas.some((p) => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase());
  return taken ? `You already have a persona called ${name}.` : '';
}

function keyProblem(key) {
  if (!key) return 'Paste the API key.';
  if (/\s/.test(key)) return 'API keys don’t contain spaces. Check what you pasted.';
  const twin = personas.find((p) => p.key === key);
  return twin ? `That key is already saved as ${twin.name}.` : '';
}

// Shows the last four characters so keys can be told apart, unless the key
// is short enough that four characters would give too much away.
function maskKey(key) {
  return key.length >= 12 ? MASK + key.slice(-4) : MASK;
}

// ───────────── Helpers ─────────────

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(icon, label, onClick) {
  const button = element('button', 'icon-button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(HermesIcons.create(icon));
  button.addEventListener('click', onClick);
  return button;
}

function textButton(text, className, onClick) {
  const button = element('button', className, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function messageElement() {
  const node = element('p', 'message');
  node.setAttribute('role', 'alert');
  node.hidden = true;
  return node;
}

function showMessage(node, text) {
  node.replaceChildren(HermesIcons.create('alert'), element('span', '', text));
  node.hidden = false;
}

function hideMessage(node) {
  node.hidden = true;
  node.replaceChildren();
}
