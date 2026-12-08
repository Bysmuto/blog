const $ = id => document.getElementById(id)
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const fmt = d => new Date(d).toLocaleString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const typeNames = { image: 'Foto', video: 'Vídeo', audio: 'Áudio' }
const defaultName = 'Diário'
const defaultLabels = [
  { id: 'corpo', name: 'Corpo' },
  { id: 'trabalho', name: 'Trabalho' },
  { id: 'financas', name: 'Finanças' }
]

// ---------- storage (IndexedDB, inside the browser, on this computer) ----------
// store "posts": one record per post   store "meta": site name and label list

const db = new Promise(resolve => {
  const r = indexedDB.open('journal', 2)
  r.onupgradeneeded = () => {
    if (!r.result.objectStoreNames.contains('posts')) r.result.createObjectStore('posts', { keyPath: 'id' })
    if (!r.result.objectStoreNames.contains('meta')) r.result.createObjectStore('meta', { keyPath: 'key' })
  }
  r.onsuccess = () => resolve(r.result)
})

const run = async (name, mode, fn) => {
  const store = (await db).transaction(name, mode).objectStore(name)
  return new Promise(resolve => {
    const r = fn(store)
    r.onsuccess = () => resolve(r.result)
  })
}

const getAll = () => run('posts', 'readonly', s => s.getAll())
const put = post => run('posts', 'readwrite', s => s.put(post))
const remove = id => run('posts', 'readwrite', s => s.delete(id))
const getMeta = async key => { const r = await run('meta', 'readonly', s => s.get(key)); return r && r.value }
const setMeta = (key, value) => run('meta', 'readwrite', s => s.put({ key, value }))

// ask the browser not to clear our data when disk space runs low
if (navigator.storage && navigator.storage.persist) navigator.storage.persist()

// ---------- menus, notifications and confirmation ----------

function closeMenus() {
  document.querySelectorAll('.popover').forEach(m => {
    m.hidden = true
    m.previousElementSibling.setAttribute('aria-expanded', 'false')
  })
}

function toggleMenu(id) {
  const m = $(id)
  const wasHidden = m.hidden
  closeMenus()
  m.hidden = !wasHidden
  m.previousElementSibling.setAttribute('aria-expanded', String(wasHidden))
}

document.addEventListener('click', e => { if (!e.target.closest('.menu')) closeMenus() })
document.addEventListener('keydown', e => { if (e.key == 'Escape') closeMenus() })

let timer
function toast(message) {
  $('toast').textContent = message
  $('toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => $('toast').hidden = true, 3000)
}

let onConfirm
function ask(title, message, action) {
  $('confirmTitle').textContent = title
  $('confirmText').textContent = message
  onConfirm = action
  $('confirmDlg').returnValue = ''
  $('confirmDlg').showModal()
}

$('confirmDlg').onclose = () => { if ($('confirmDlg').returnValue == 'ok') onConfirm() }

// ---------- site name ----------

let siteName = defaultName

function applyName() {
  $('siteTitle').textContent = siteName
  document.title = siteName
}

function openName() {
  closeMenus()
  $('nameInput').value = siteName
  $('nameDlg').showModal()
  $('nameInput').select()
}

async function saveName(e) {
  e.preventDefault()
  siteName = $('nameInput').value.trim() || defaultName
  await setMeta('siteName', siteName)
  applyName()
  $('nameDlg').close()
  toast('Nome do site atualizado')
}

// ---------- labels ----------

let labels = []
let filter = []   // label ids currently used to filter the list of posts

const refreshLabels = () => { renderFilters(); renderChips(); load() }

function renderFilters() {
  filter = filter.filter(id => labels.some(l => l.id == id))
  $('filters').innerHTML = labels.map(l => `
    <label class="chip">
      <input type="checkbox" ${filter.includes(l.id) ? 'checked' : ''} onchange="toggleFilter('${l.id}')">
      <span>${esc(l.name)}</span>
    </label>`).join('') + (filter.length ? '<button class="text" onclick="clearFilter()">Limpar filtro</button>' : '')
}

function toggleFilter(id) {
  filter = filter.includes(id) ? filter.filter(x => x != id) : filter.concat(id)
  renderFilters()
  render()
}

function clearFilter() {
  filter = []
  renderFilters()
  render()
}

function openLabels() {
  closeMenus()
  renderLabelList()
  $('labelsDlg').showModal()
}

function renderLabelList() {
  $('labelList').innerHTML = labels.length ? labels.map(l => `
    <li>
      <input type="text" class="field" value="${esc(l.name)}" aria-label="Nome do rótulo" onchange="renameLabel('${l.id}', this)">
      <button type="button" class="text" onclick="delLabel('${l.id}')">Excluir</button>
    </li>`).join('') : '<li class="none">Nenhum rótulo criado.</li>'
}

async function addLabel(e) {
  e.preventDefault()
  const name = $('newLabel').value.trim()
  if (!name) return
  labels.push({ id: 'l' + Date.now(), name })
  $('newLabel').value = ''
  await setMeta('labels', labels)
  renderLabelList()
  refreshLabels()
  $('newLabel').focus()
}

async function renameLabel(id, input) {
  const l = labels.find(l => l.id == id)
  l.name = input.value.trim() || l.name
  input.value = l.name
  await setMeta('labels', labels)
  refreshLabels()
}

function delLabel(id) {
  const l = labels.find(l => l.id == id)
  ask('Excluir rótulo', `O rótulo “${l.name}” será removido de todas as publicações. As publicações não serão excluídas.`, async () => {
    labels = labels.filter(x => x.id != id)
    for (const p of await getAll()) {
      if ((p.labels || []).includes(id)) {
        p.labels = p.labels.filter(x => x != id)
        await put(p)
      }
    }
    await setMeta('labels', labels)
    renderLabelList()
    refreshLabels()
    toast('Rótulo excluído')
  })
}

// ---------- posts ----------

let posts = []
let items = []      // media attached to the post being written
let chosen = []     // label ids chosen for the post being written
let editing = null

const media = m => {
  const src = URL.createObjectURL(m.blob)
  if (m.type == 'image') return `<img src="${src}" alt="">`
  if (m.type == 'video') return `<video src="${src}" controls></video>`
  return `<audio src="${src}" controls></audio>`
}

const tags = p => {
  const mine = (p.labels || []).map(id => labels.find(l => l.id == id)).filter(Boolean)
  return mine.length ? `<div class="tags">${mine.map(l => `<button class="tag" onclick="toggleFilter('${l.id}')">${esc(l.name)}</button>`).join('')}</div>` : ''
}

async function load() {
  posts = (await getAll()).sort((a, b) => b.date.localeCompare(a.date))
  render()
}

function render() {
  const shown = filter.length ? posts.filter(p => (p.labels || []).some(id => filter.includes(id))) : posts
  $('posts').innerHTML = shown.length ? shown.map(p => `
    <article>
      <div class="meta">
        <time>${fmt(p.date)}</time>
        <div>
          <button class="text" onclick="edit(${p.id})">Editar</button>
          <button class="text del" onclick="del(${p.id})">Excluir</button>
        </div>
      </div>
      ${tags(p)}
      <h2>${esc(p.title)}</h2>
      <div class="body">${esc(p.text)}</div>
      ${p.media.map(media).join('')}
    </article>`).join('') : `<div class="empty">${posts.length
      ? 'Nenhuma publicação com os rótulos selecionados.'
      : 'Nenhuma publicação ainda.<br>Clique em “Novo conteúdo” para começar.'}</div>`
}

function renderItems() {
  $('items').innerHTML = items.map((m, i) => `
    <li>
      <span class="tag">${typeNames[m.type]}</span>
      <span class="name">${esc(m.name)}</span>
      <button type="button" class="text" onclick="removeItem(${i})">Remover</button>
    </li>`).join('')
}

function removeItem(i) {
  items.splice(i, 1)
  renderItems()
}

function renderChips() {
  chosen = chosen.filter(id => labels.some(l => l.id == id))
  $('chips').innerHTML = labels.map(l => `
    <label class="chip">
      <input type="checkbox" ${chosen.includes(l.id) ? 'checked' : ''} onchange="toggleChosen('${l.id}')">
      <span>${esc(l.name)}</span>
    </label>`).join('') + '<button type="button" class="text" onclick="openLabels()">Gerenciar rótulos</button>'
}

function toggleChosen(id) {
  chosen = chosen.includes(id) ? chosen.filter(x => x != id) : chosen.concat(id)
}

function newNote() {
  closeMenus()
  $('composer').showModal()
}

function pick(accept) {
  closeMenus()
  $('picker').accept = accept
  $('picker').click()
}

function picked(e) {
  items = items.concat([...e.target.files].map(f => ({ name: f.name, type: f.type.split('/')[0], blob: f })))
  e.target.value = ''
  renderItems()
  if (!$('composer').open) $('composer').showModal()
}

async function save(e) {
  e.preventDefault()
  const old = editing ? posts.find(p => p.id == editing) : null
  await put({
    id: editing || Date.now(),
    title: $('title').value,
    text: $('text').value,
    date: old ? old.date : new Date().toISOString(),
    labels: chosen,
    media: items
  })
  toast(editing ? 'Alterações salvas' : 'Publicação criada')
  $('composer').close()
  load()
}

function edit(id) {
  const p = posts.find(p => p.id == id)
  editing = id
  items = p.media.slice()
  chosen = (p.labels || []).slice()
  $('title').value = p.title
  $('text').value = p.text
  $('dlgTitle').textContent = 'Editar publicação'
  $('saveBtn').textContent = 'Salvar alterações'
  renderItems()
  renderChips()
  $('composer').showModal()
}

// every time the editor closes, go back to a blank "new post" state
$('composer').onclose = () => {
  editing = null
  items = []
  chosen = []
  $('form').reset()
  $('dlgTitle').textContent = 'Nova publicação'
  $('saveBtn').textContent = 'Publicar'
  renderItems()
  renderChips()
}

function del(id) {
  ask('Excluir publicação', 'Esta publicação e todos os seus arquivos serão excluídos. Essa ação não pode ser desfeita.', async () => {
    await remove(id)
    toast('Publicação excluída')
    load()
  })
}

// ---------- backup: one .journal file holding everything ----------
// layout: 12 characters (header size) + JSON header + all media files back to back
// header: { siteName, labels, posts }   (older backups hold just the list of posts)

async function exportAll() {
  const files = []
  const list = (await getAll()).map(p => ({
    id: p.id, title: p.title, text: p.text, date: p.date, labels: p.labels || [],
    media: p.media.map(m => {
      files.push(m.blob)
      return { name: m.name, type: m.type, mime: m.blob.type, size: m.blob.size }
    })
  }))
  const header = new Blob([JSON.stringify({ siteName, labels, posts: list })])
  const out = new Blob([String(header.size).padStart(12, '0'), header].concat(files))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(out)
  a.download = siteName + '-' + new Date().toISOString().slice(0, 10) + '.journal'
  a.click()
  toast('Backup exportado')
}

async function importAll(e) {
  const file = e.target.files[0]
  const size = +(await file.slice(0, 12).text())
  const header = JSON.parse(await file.slice(12, 12 + size).text())
  const list = Array.isArray(header) ? header : header.posts
  let pos = 12 + size
  for (const p of list) {
    for (const m of p.media) {
      m.blob = file.slice(pos, pos + m.size, m.mime)
      pos += m.size
      delete m.size
      delete m.mime
    }
    await put(p)
  }
  if (!Array.isArray(header)) {
    siteName = header.siteName
    header.labels.forEach(l => {
      const mine = labels.find(x => x.id == l.id)
      if (mine) mine.name = l.name
      else labels.push(l)
    })
    await setMeta('siteName', siteName)
    await setMeta('labels', labels)
    applyName()
  }
  e.target.value = ''
  toast('Backup importado')
  refreshLabels()
}

// ---------- start ----------

async function init() {
  siteName = (await getMeta('siteName')) || defaultName
  const stored = await getMeta('labels')
  labels = stored || defaultLabels
  if (!stored) await setMeta('labels', labels)
  applyName()
  renderFilters()
  renderChips()
  load()
}

init()
