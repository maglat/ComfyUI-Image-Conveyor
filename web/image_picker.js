import { app } from '../../scripts/app.js'
import { api } from '../../scripts/api.js'
import '../../scripts/domWidget.js'

const EXTENSION_NAME = 'Comfy.ImagePicker'
const NODE_CLASS = 'ImagePicker'
const STATE_WIDGET = 'state_json'
const CUSTOM_WIDGET_INPUT = 'picker_ui'
const CUSTOM_WIDGET_TYPE = 'IMAGE_PICKER_UI'
const STYLE_ID = 'comfy-image-picker-style'
const SLOT_COUNT = 15
const MIN_WIDTH = 520
const MIN_HEIGHT = 700
const GALLERY_HEIGHT = 300

let dragPayload = null
let filesCache = null
let dirsCache = null
let dataPromise = null

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = `
    .ip-root { display: flex; flex-direction: column; gap: 6px; height: auto;
      font-family: inherit; font-size: 11px; color: #d7dde6; box-sizing: border-box; padding: 4px; }
    .ip-header { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
    .ip-header button { background: #2a3240; color: #d7dde6; border: 1px solid #3d4757; border-radius: 4px;
      padding: 2px 6px; cursor: pointer; font-size: 11px; line-height: 1.4; white-space: nowrap; }
    .ip-header button:hover { background: #364152; }
    .ip-header button:disabled { opacity: .4; cursor: default; }
    .ip-breadcrumb { display: flex; align-items: center; gap: 2px; overflow: hidden; flex: 1; min-width: 60px; }
    .ip-crumb { background: transparent !important; border: none !important; color: #8fc7ff !important; padding: 1px 3px !important; }
    .ip-crumb:hover { text-decoration: underline; }
    .ip-crumb-sep { color: #6b7687; }
    .ip-slots { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; }
    .ip-slot { position: relative; aspect-ratio: 1 / 1; border-radius: 5px; overflow: hidden; background: #1c222c;
      border: 1px dashed #465063; display: flex; align-items: center; justify-content: center; }
    .ip-slot-filled { border-style: solid; border-color: #4d7fb5; cursor: grab; }
    .ip-slot img { width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
    .ip-slot-empty { color: #6f7b8d; font-size: 10px; }
    .ip-slot-label { position: absolute; left: 3px; bottom: 2px; background: rgba(0,0,0,.65); color: #fff;
      font-size: 9px; padding: 0 3px; border-radius: 3px; pointer-events: none; }
    .ip-slot-clear { position: absolute; right: 2px; top: 2px; width: 16px; height: 16px; border-radius: 50%;
      border: none; background: rgba(0,0,0,.7); color: #fff; font-size: 11px; line-height: 1; cursor: pointer; padding: 0; }
    .ip-slot-clear:hover { background: #b33939; }
    .ip-dragover { outline: 2px solid #6fb3ff; outline-offset: -2px; }
    .ip-gallery-wrap { height: ${GALLERY_HEIGHT}px; max-height: ${GALLERY_HEIGHT}px; overflow-y: auto; border: 1px solid #2c3441;
      border-radius: 5px; background: #151a22; padding: 4px; box-sizing: border-box; }
    .ip-gallery-wrap.ip-drop-active { border-color: #6fb3ff; background: #1b2534; }
    .ip-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 4px; }
    .ip-card { border-radius: 4px; overflow: hidden; background: #202733; border: 1px solid #303a49; cursor: pointer;
      display: flex; flex-direction: column; }
    .ip-card:hover { border-color: #5b8fd0; }
    .ip-image-card { cursor: grab; }
    .ip-card img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; display: block; pointer-events: none; background: #111; }
    .ip-card-name { font-size: 9px; padding: 2px 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      color: #aeb8c7; }
    .ip-folder-card { align-items: center; justify-content: center; padding: 6px 2px; background: #232c3b; }
    .ip-folder-icon { font-size: 26px; line-height: 1; }
    .ip-empty { color: #6f7b8d; padding: 10px; text-align: center; grid-column: 1 / -1; }
  `
  document.head.appendChild(style)
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]))
}

function thumbUrl(relativePath, size = 128) {
  return `/image-conveyor/thumbnail?relative_path=${encodeURIComponent(relativePath)}&size=${size}`
}

async function ensureData(force = false) {
  if (!force && filesCache && dirsCache) return
  if (!force && dataPromise) return dataPromise
  const promise = (async () => {
    const [filesRes, dirsRes] = await Promise.all([
      api.fetchApi('/image-conveyor/input-files' + (force ? '?refresh=1' : '')),
      api.fetchApi('/image-conveyor/input-directories')
    ])
    const filesJson = await filesRes.json()
    const dirsJson = await dirsRes.json()
    filesCache = Array.isArray(filesJson.files) ? filesJson.files : []
    dirsCache = Array.isArray(dirsJson.directories) ? dirsJson.directories : []
  })()
  dataPromise = promise
  try {
    await promise
  } finally {
    dataPromise = null
  }
}

function stateWidgetOf(node) {
  return node.widgets?.find((widget) => widget.name === STATE_WIDGET)
}

function normalizeSlot(value) {
  if (!value || typeof value !== 'object') return null
  const annotated = String(value.annotated || '').trim()
  if (!annotated.endsWith(' [input]')) return null
  const relativePath = annotated.slice(0, -' [input]'.length)
  const slash = relativePath.lastIndexOf('/')
  return {
    annotated,
    filename: slash >= 0 ? relativePath.slice(slash + 1) : relativePath,
    subfolder: slash >= 0 ? relativePath.slice(0, slash) : '',
    type: 'input'
  }
}

function readSlots(node) {
  const raw = stateWidgetOf(node)?.value
  let data = {}
  try {
    data = JSON.parse(raw || '{}')
  } catch {
    data = {}
  }
  const source = Array.isArray(data.slots) ? data.slots : []
  return Array.from({ length: SLOT_COUNT }, (_unused, index) => normalizeSlot(source[index]))
}

function writeSlots(node, slots) {
  const widget = stateWidgetOf(node)
  if (!widget) return
  widget.value = JSON.stringify({ version: 1, slots })
  widget.callback?.(widget.value)
  node.setDirtyCanvas?.(true, true)
  node.graph?.change?.()
}

function slotFromPath(relativePath) {
  const slash = relativePath.lastIndexOf('/')
  const filename = slash >= 0 ? relativePath.slice(slash + 1) : relativePath
  const subfolder = slash >= 0 ? relativePath.slice(0, slash) : ''
  return { annotated: `${relativePath} [input]`, filename, subfolder, type: 'input' }
}

function slotPath(slot) {
  return slot.annotated.slice(0, -' [input]'.length)
}

function childFolders(currentPath) {
  const prefix = currentPath ? `${currentPath}/` : ''
  const names = []
  for (const directory of dirsCache || []) {
    if (!directory.startsWith(prefix)) continue
    const rest = directory.slice(prefix.length)
    if (!rest || rest.includes('/')) continue
    names.push(rest)
  }
  names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  return names
}

function childFiles(node, currentPath) {
  const files = (filesCache || []).filter((file) => String(file.subfolder || '') === currentPath)
  const direction = node.__ip?.sortDir === 'oldest' ? 1 : -1
  files.sort((a, b) => {
    const diff = ((a.mtime_ns || 0) - (b.mtime_ns || 0)) * direction
    if (diff !== 0) return diff
    return String(a.filename).localeCompare(String(b.filename), undefined, { sensitivity: 'base' })
  })
  return files
}

function renderSlots(node) {
  const slotsEl = node.__ip.slotsEl
  slotsEl.innerHTML = ''
  const slots = readSlots(node)
  slots.forEach((slot, index) => {
    const cell = document.createElement('div')
    cell.className = 'ip-slot' + (slot ? ' ip-slot-filled' : '')
    cell.dataset.index = String(index)
    cell.title = slot ? slotPath(slot) : `Ref ${index + 1} — Bild hierher ziehen`
    if (slot) {
      const img = document.createElement('img')
      img.src = thumbUrl(slotPath(slot))
      img.loading = 'lazy'
      img.draggable = false
      cell.appendChild(img)
      const label = document.createElement('span')
      label.className = 'ip-slot-label'
      label.textContent = `Ref ${index + 1}`
      cell.appendChild(label)
      const clear = document.createElement('button')
      clear.className = 'ip-slot-clear'
      clear.textContent = '×'
      clear.title = 'Slot leeren'
      clear.addEventListener('click', (event) => {
        event.stopPropagation()
        const next = readSlots(node)
        next[index] = null
        writeSlots(node, next)
        renderSlots(node)
      })
      cell.appendChild(clear)
      cell.draggable = true
      cell.addEventListener('dragstart', (event) => {
        dragPayload = { type: 'slot', index }
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', `slot:${index}`)
      })
      cell.addEventListener('dragend', () => { dragPayload = null })
    } else {
      const placeholder = document.createElement('span')
      placeholder.className = 'ip-slot-empty'
      placeholder.textContent = `Ref ${index + 1}`
      cell.appendChild(placeholder)
    }
    cell.addEventListener('dragover', (event) => {
      event.preventDefault()
      cell.classList.add('ip-dragover')
    })
    cell.addEventListener('dragleave', () => cell.classList.remove('ip-dragover'))
    cell.addEventListener('drop', (event) => {
      event.preventDefault()
      cell.classList.remove('ip-dragover')
      handleSlotDrop(node, index)
    })
    slotsEl.appendChild(cell)
  })
}

function handleSlotDrop(node, targetIndex) {
  const payload = dragPayload
  dragPayload = null
  if (!payload) return
  const slots = readSlots(node)
  if (payload.type === 'file') {
    slots[targetIndex] = slotFromPath(payload.path)
  } else if (payload.type === 'slot') {
    if (payload.index === targetIndex) return
    const tmp = slots[targetIndex]
    slots[targetIndex] = slots[payload.index]
    slots[payload.index] = tmp
  }
  writeSlots(node, slots)
  renderSlots(node)
}

function assignToFirstEmpty(node, relativePath) {
  const slots = readSlots(node)
  const emptyIndex = slots.findIndex((slot) => slot === null)
  if (emptyIndex < 0) return
  slots[emptyIndex] = slotFromPath(relativePath)
  writeSlots(node, slots)
  renderSlots(node)
}

function renderBreadcrumb(node) {
  const crumbEl = node.__ip.crumbEl
  crumbEl.innerHTML = ''
  const currentPath = node.__ip.currentPath || ''
  const rootButton = document.createElement('button')
  rootButton.className = 'ip-crumb'
  rootButton.textContent = 'input'
  rootButton.addEventListener('click', () => enterFolder(node, ''))
  crumbEl.appendChild(rootButton)
  if (!currentPath) return
  let accumulated = ''
  for (const part of currentPath.split('/')) {
    accumulated = accumulated ? `${accumulated}/${part}` : part
    const separator = document.createElement('span')
    separator.className = 'ip-crumb-sep'
    separator.textContent = '/'
    crumbEl.appendChild(separator)
    const button = document.createElement('button')
    button.className = 'ip-crumb'
    button.textContent = part
    const target = accumulated
    button.addEventListener('click', () => enterFolder(node, target))
    crumbEl.appendChild(button)
  }
}

function renderGallery(node) {
  const galleryEl = node.__ip.galleryEl
  galleryEl.innerHTML = ''
  const currentPath = node.__ip.currentPath || ''
  const folders = childFolders(currentPath)
  const files = childFiles(node, currentPath)
  if (!folders.length && !files.length) {
    const empty = document.createElement('div')
    empty.className = 'ip-empty'
    empty.textContent = 'Keine Bilder oder Ordner in diesem Ordner.'
    galleryEl.appendChild(empty)
    return
  }
  for (const name of folders) {
    const card = document.createElement('div')
    card.className = 'ip-card ip-folder-card'
    card.title = `${name} — Doppelklick zum Öffnen`
    card.innerHTML = `<div class="ip-folder-icon">📁</div><div class="ip-card-name">${escapeHtml(name)}</div>`
    card.addEventListener('dblclick', () => enterFolder(node, currentPath ? `${currentPath}/${name}` : name))
    galleryEl.appendChild(card)
  }
  for (const file of files) {
    const relativePath = file.relative_path
    const card = document.createElement('div')
    card.className = 'ip-card ip-image-card'
    card.title = `${relativePath} — auf einen Slot ziehen`
    card.draggable = true
    const img = document.createElement('img')
    img.src = thumbUrl(relativePath)
    img.loading = 'lazy'
    img.draggable = false
    const nameEl = document.createElement('div')
    nameEl.className = 'ip-card-name'
    nameEl.textContent = file.filename
    card.appendChild(img)
    card.appendChild(nameEl)
    card.addEventListener('dragstart', (event) => {
      dragPayload = { type: 'file', path: relativePath }
      event.dataTransfer.effectAllowed = 'copy'
      event.dataTransfer.setData('text/plain', relativePath)
    })
    card.addEventListener('dragend', () => { dragPayload = null })
    card.addEventListener('dblclick', () => assignToFirstEmpty(node, relativePath))
    galleryEl.appendChild(card)
  }
}

function updateSortButton(node) {
  const button = node.__ip.sortButton
  if (!button) return
  button.textContent = node.__ip.sortDir === 'oldest' ? 'Sort: Oldest ↑' : 'Sort: Newest ↓'
}

function renderAll(node) {
  if (!node.__ip) return
  renderSlots(node)
  renderBreadcrumb(node)
  renderGallery(node)
  updateSortButton(node)
  node.__ip.upButton.disabled = !node.__ip.currentPath
}

function enterFolder(node, path) {
  node.__ip.currentPath = path || ''
  renderAll(node)
}

function goUp(node) {
  const currentPath = node.__ip.currentPath || ''
  if (!currentPath) return
  const slash = currentPath.lastIndexOf('/')
  enterFolder(node, slash >= 0 ? currentPath.slice(0, slash) : '')
}

function toggleSort(node) {
  node.__ip.sortDir = node.__ip.sortDir === 'oldest' ? 'newest' : 'oldest'
  renderAll(node)
}

async function refreshData(node) {
  try {
    await ensureData(true)
  } catch {
    return
  }
  renderAll(node)
}

async function uploadFiles(node, fileList) {
  const files = Array.from(fileList || [])
  if (!files.length) return
  const subfolder = node.__ip.currentPath || ''
  try {
    for (const file of files) {
      const form = new FormData()
      form.append('image', file, file.name)
      form.append('type', 'input')
      form.append('subfolder', subfolder)
      const response = await api.fetchApi('/upload/image', { method: 'POST', body: form })
      if (!response.ok) {
        window.alert(`Upload fehlgeschlagen für ${file.name}.`)
      }
    }
    await ensureData(true)
    renderAll(node)
  } catch (error) {
    window.alert(`Upload fehlgeschlagen: ${error}`)
  }
}

async function createFolder(node) {
  const name = (window.prompt('Name des neuen Unterordners:') || '').trim()
  if (!name) return
  try {
    const response = await api.fetchApi('/image-conveyor-picker/mkdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent: node.__ip.currentPath || '', name })
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok) {
      window.alert(json.error || 'Ordner konnte nicht erstellt werden.')
      return
    }
    await ensureData(true)
    renderAll(node)
  } catch (error) {
    window.alert(`Ordner konnte nicht erstellt werden: ${error}`)
  }
}

function buildPickerDom(node) {
  injectStyle()
  const root = document.createElement('div')
  root.className = 'ip-root'
  root.innerHTML = `
    <div class="ip-slots"></div>
    <div class="ip-header">
      <button class="ip-up" title="Eine Ebene höher">↑ Up</button>
      <div class="ip-breadcrumb"></div>
      <button class="ip-newfolder" title="Neuen Unterordner erstellen">＋ Folder</button>
      <button class="ip-addimage" title="Bilder in diesen Ordner hochladen">＋ Image</button>
      <button class="ip-sort" title="Sortierung umschalten">Sort: Newest ↓</button>
      <button class="ip-refresh" title="Liste neu laden">⟳</button>
      <input class="ip-file-input" type="file" accept="image/*" multiple style="display:none">
    </div>
    <div class="ip-gallery-wrap"><div class="ip-gallery"></div></div>
  `
  node.__ip = {
    root,
    upButton: root.querySelector('.ip-up'),
    crumbEl: root.querySelector('.ip-breadcrumb'),
    slotsEl: root.querySelector('.ip-slots'),
    galleryWrap: root.querySelector('.ip-gallery-wrap'),
    galleryEl: root.querySelector('.ip-gallery'),
    sortButton: root.querySelector('.ip-sort'),
    fileInput: root.querySelector('.ip-file-input'),
    currentPath: '',
    sortDir: 'newest'
  }
  node.__ip.upButton.addEventListener('click', () => goUp(node))
  node.__ip.sortButton.addEventListener('click', () => toggleSort(node))
  root.querySelector('.ip-newfolder').addEventListener('click', () => createFolder(node))
  root.querySelector('.ip-addimage').addEventListener('click', () => node.__ip.fileInput.click())
  node.__ip.fileInput.addEventListener('change', () => {
    const files = node.__ip.fileInput.files
    uploadFiles(node, files).finally(() => { node.__ip.fileInput.value = '' })
  })
  root.querySelector('.ip-refresh').addEventListener('click', () => refreshData(node))

  const galleryWrap = node.__ip.galleryWrap
  galleryWrap.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    galleryWrap.classList.add('ip-drop-active')
  })
  galleryWrap.addEventListener('dragleave', () => galleryWrap.classList.remove('ip-drop-active'))
  galleryWrap.addEventListener('drop', (event) => {
    if (!event.dataTransfer?.types?.includes('Files')) return
    event.preventDefault()
    galleryWrap.classList.remove('ip-drop-active')
    uploadFiles(node, event.dataTransfer.files)
  })
  return root
}

function initializeNode(node) {
  if (node.__ipInitialized) return
  node.__ipInitialized = true
  const stateWidget = stateWidgetOf(node)
  if (stateWidget) {
    stateWidget.hidden = true
    stateWidget.options.hidden = true
  }
  const oldSize = node.size || [MIN_WIDTH, MIN_HEIGHT]
  node.setSize?.([Math.max(oldSize[0] || MIN_WIDTH, MIN_WIDTH), Math.max(oldSize[1] || MIN_HEIGHT, MIN_HEIGHT)])
  renderAll(node)
  ensureData().then(() => renderAll(node)).catch(() => {})
  const previousConfigure = node.onConfigure
  node.onConfigure = function (...args) {
    previousConfigure?.apply(this, args)
    requestAnimationFrame(() => renderAll(node))
  }
}

app.registerExtension({
  name: EXTENSION_NAME,

  beforeRegisterNodeDef(_nodeType, nodeData) {
    if (nodeData.name !== NODE_CLASS) return
    const required = nodeData?.input?.required
    if (!required || required[CUSTOM_WIDGET_INPUT]) return
    nodeData.input.required = {
      ...required,
      [CUSTOM_WIDGET_INPUT]: [CUSTOM_WIDGET_TYPE, {}]
    }
  },

  getCustomWidgets() {
    return {
      [CUSTOM_WIDGET_TYPE](node, inputName) {
        const root = buildPickerDom(node)
        const widget = node.addDOMWidget(inputName, CUSTOM_WIDGET_TYPE, root, {
          getMinHeight: () => MIN_HEIGHT,
          getHeight: () => '100%',
          serialize: false
        })
        widget.serialize = false
        initializeNode(node)
        return { widget, minHeight: MIN_HEIGHT, minWidth: MIN_WIDTH }
      }
    }
  }
})
