const $ = id => document.getElementById(id)
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const fmt = d => new Date(d).toLocaleString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const labels = { image: 'Foto', video: 'Vídeo', audio: 'Áudio' }

// ---------- storage (IndexedDB, inside the browser, on this computer) ----------

const db = new Promise(resolve => {
  const r = indexedDB.open('journal', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('posts', { keyPath: 'id' })
  r.onsuccess = () => resolve(r.result)
})

const run = async (mode, fn) => {
  const store = (await db).transaction('posts', mode).objectStore('posts')
  return new Promise(resolve => {
    const r = fn(store)
    r.onsuccess = () => resolve(r.result)
  })
}

const getAll = () => run('readonly', s => s.getAll())
const put = post => run('readwrite', s => s.put(post))
const remove = id => run('readwrite', s => s.delete(id))

// ask the browser not to clear our data when disk space runs low
if (navigator.storage && navigator.storage.persist) navigator.storage.persist()

// ---------- menus and notifications ----------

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

// ---------- posts ----------

let posts = []
let items = []      // media attached to the post being written
let editing = null

const media = m => {
  const src = URL.createObjectURL(m.blob)
  if (m.type == 'image') return `<img src="${src}" alt="">`
  if (m.type == 'video') return `<video src="${src}" controls></video>`
  return `<audio src="${src}" controls></audio>`
}

async function load() {
  posts = (await getAll()).sort((a, b) => b.date.localeCompare(a.date))
  $('posts').innerHTML = posts.length ? posts.map(p => `
    <article>
      <div class="meta">
        <time>${fmt(p.date)}</time>
        <div>
          <button class="text" onclick="edit(${p.id})">Editar</button>
          <button class="text del" onclick="del(${p.id})">Excluir</button>
        </div>
      </div>
      <h2>${esc(p.title)}</h2>
      <div class="body">${esc(p.text)}</div>
      ${p.media.map(media).join('')}
    </article>`).join('') : '<div class="empty">Nenhuma publicação ainda.<br>Clique em “Novo conteúdo” para começar.</div>'
}

function renderItems() {
  $('items').innerHTML = items.map((m, i) => `
    <li>
      <span class="tag">${labels[m.type]}</span>
      <span class="name">${esc(m.name)}</span>
      <button type="button" class="text" onclick="removeItem(${i})">Remover</button>
    </li>`).join('')
}

function removeItem(i) {
  items.splice(i, 1)
  renderItems()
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
  $('title').value = p.title
  $('text').value = p.text
  $('dlgTitle').textContent = 'Editar publicação'
  $('saveBtn').textContent = 'Salvar alterações'
  renderItems()
  $('composer').showModal()
}

// every time the editor closes, go back to a blank "new post" state
$('composer').onclose = () => {
  editing = null
  items = []
  $('form').reset()
  $('dlgTitle').textContent = 'Nova publicação'
  $('saveBtn').textContent = 'Publicar'
  renderItems()
}

let toDelete
function del(id) {
  toDelete = id
  $('confirmDlg').returnValue = ''
  $('confirmDlg').showModal()
}

$('confirmDlg').onclose = async () => {
  if ($('confirmDlg').returnValue != 'ok') return
  await remove(toDelete)
  toast('Publicação excluída')
  load()
}

// ---------- backup: one .journal file holding every post and media file ----------
// layout: 12 characters (header size) + JSON header + all media files back to back

async function exportAll() {
  const files = []
  const meta = (await getAll()).map(p => ({
    id: p.id, title: p.title, text: p.text, date: p.date,
    media: p.media.map(m => {
      files.push(m.blob)
      return { name: m.name, type: m.type, mime: m.blob.type, size: m.blob.size }
    })
  }))
  const header = new Blob([JSON.stringify(meta)])
  const out = new Blob([String(header.size).padStart(12, '0'), header].concat(files))
  const a = document.createElement('a')
  a.href = URL.createObjectURL(out)
  a.download = 'diario-' + new Date().toISOString().slice(0, 10) + '.journal'
  a.click()
  toast('Backup exportado')
}

async function importAll(e) {
  const file = e.target.files[0]
  const size = +(await file.slice(0, 12).text())
  const meta = JSON.parse(await file.slice(12, 12 + size).text())
  let pos = 12 + size
  for (const p of meta) {
    for (const m of p.media) {
      m.blob = file.slice(pos, pos + m.size, m.mime)
      pos += m.size
      delete m.size
      delete m.mime
    }
    await put(p)
  }
  e.target.value = ''
  toast('Backup importado')
  load()
}

load()
