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
const ROOTS = ['input', 'output']

let dragPayload = null
const rootCache = {
  input: { files: null, dirs: null },
  output: { files: null, dirs: null }
}
const dataPromises = {}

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
    .ip-header button.ip-root-btn.active { background: #3d6ea8; border-color: #6fb3ff; color: #fff; }
    .ip-header button.ip-delete-btn { border-color: #7a3b3b; }
    .ip-header button.ip-delete-btn:not(:disabled):hover { background: #8c3b3b; }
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
    .ip-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 4px; align-content: start; }
    .ip-card { border-radius: 4px; overflow: hidden; background: #202733; border: 1px solid #303a49; cursor: pointer;
      display: flex; flex-direction: column; }
    .ip-card:hover { border-color: #5b8fd0; }
    .ip-image-card { cursor: grab; }
    .ip-image-card.ip-selected { border-color: #6fb3ff; box-shadow: 0 0 0 2px rgba(111,179,255,.55) inset; background: #26364c; }
    .ip-card img { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; display: block; pointer-events: none; background: #111; }
    .ip-card-name { font-size: 9px; padding: 2px 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      color: #aeb8c7; }
    .ip-folder-card { align-items: center; justify-content: center; padding: 6px 2px; background: #232c3b; }
    .ip-folder-card.ip-dragover { outline: 2px solid #6fb3ff; outline-offset: -2px; background: #26364c; }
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

function thumbUrl(root, relativePath, size = 128) {
  return `/image-conveyor-picker/thumbnail?root=${encodeURIComponent(root)}&relative_path=${encodeURIComponent(relativePath)}&size=${size}`
}

async function ensureData(root, force = false) {
  const cache = rootCache[root]
  if (!force && cache.files && cache.dirs) return
  if (!force && dataPromises[root]) return dataPromises[root]
  const promise = (async () => {
    const [filesRes, dirsRes] = await Promise.all([
      api.fetchApi(`/image-conveyor-picker/files?root=${root}`),
      api.fetchApi(`/image-conveyor-picker/directories?root=${root}`)
    ])
    const filesJson = await filesRes.json()
    const dirsJson = await dirsRes.json()
    cache.files = Array.isArray(filesJson.files) ? filesJson.files : []
    cache.dirs = Array.isArray(dirsJson.directories) ? dirsJson.directories : []
  })()
  dataPromises[root] = promise
  try {
    await promise
  } finally {
    delete dataPromises[root]
  }
}

function stateWidgetOf(node) {
  return node.widgets?.find((widget) => widget.name === STATE_WIDGET)
}

function normalizeSlot(value) {
  if (!value || typeof value !== 'object') return null
  const annotated = String(value.annotated || '').trim()
  let type = null
  let relativePath = ''
  if (annotated.endsWith(' [input]')) {
    type = 'input'
    relativePath = annotated.slice(0, -' [input]'.length)
  } else if (annotated.endsWith(' [output]')) {
    type = 'output'
    relativePath = annotated.slice(0, -' [output]'.length)
  } else {
    return null
  }
  const slash = relativePath.lastIndexOf('/')
  return {
    annotated,
    filename: slash >= 0 ? relativePath.slice(slash + 1) : relativePath,
    subfolder: slash >= 0 ? relativePath.slice(0, slash) : '',
    type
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

function slotFromPath(relativePath, type = 'input') {
  const slash = relativePath.lastIndexOf('/')
  const filename = slash >= 0 ? relativePath.slice(slash + 1) : relativePath
  const subfolder = slash >= 0 ? relativePath.slice(0, slash) : ''
  return { annotated: `${relativePath} [${type}]`, filename, subfolder, type }
}

function slotPath(slot) {
  return slot.annotated.slice(0, slot.type === 'output' ? -' [output]'.length : -' [input]'.length)
}

function childFolders(root, currentPath) {
  const prefix = currentPath ? `${currentPath}/` : ''
  const names = []
  for (const directory of rootCache[root].dirs || []) {
    if (!directory.startsWith(prefix)) continue
    const rest = directory.slice(prefix.length)
    if (!rest || rest.includes('/')) continue
    names.push(rest)
  }
  names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  return names
}

function childFiles(node, root, currentPath) {
  const files = (rootCache[root].files || []).filter((file) => String(file.subfolder || '') === currentPath)
  const direction = node.__ip?.sortDir === 'oldest' ? 1 : -1
  files.sort((a, b) => {
    const diff = ((a.mtime_ns || 0) - (b.mtime_ns || 0)) * direction
    if (diff !== 0) return diff
    return String(a.filename).localeCompare(String(b.filename), undefined, { sensitivity: 'base' })
  })
  return files
}

function updateDeleteButton(node) {
  const button = node.__ip.deleteButton
  if (!button) return
  button.disabled = node.__ip.selected.size === 0
  button.textContent = node.__ip.selected.size > 0 ? `🗑 Delete (${node.__ip.selected.size})` : '🗑 Delete'
}

function updateRootButtons(node) {
  for (const button of node.__ip.rootButtons) {
    button.classList.toggle('active', button.dataset.root === node.__ip.rootName)
  }
  node.__ip.addImageButton.disabled = node.__ip.rootName !== 'input'
  node.__ip.addImageButton.title = node.__ip.rootName === 'input'
    ? 'Bilder in diesen Ordner hochladen'
    : 'Upload nur im Input-Ordner möglich'
}

function updateSelectionDom(node) {
  const selected = node.__ip.selected
  for (const card of node.__ip.domRoot.querySelectorAll('.ip-image-card')) {
    card.classList.toggle('ip-selected', selected.has(card.dataset.path))
  }
  for (const card of node.__ip.domRoot.querySelectorAll('.ip-folder-card')) {
    card.classList.toggle('ip-selected', selected.has(`${card.dataset.folder}/`))
  }
  updateDeleteButton(node)
}

function visibleSlotIndices(node) {
  const connected = []
  const outputs = node.outputs || []
  outputs.forEach((output, index) => {
    if (index < SLOT_COUNT && Array.isArray(output.links) && output.links.length > 0) connected.push(index)
  })
  if (!connected.length) return Array.from({ length: SLOT_COUNT }, (_unused, index) => index)
  return connected.sort((a, b) => a - b)
}

function renderSlots(node) {
  const slotsEl = node.__ip.slotsEl
  slotsEl.innerHTML = ''
  const slots = readSlots(node)
  visibleSlotIndices(node).forEach((index) => {
    const slot = slots[index]
    const cell = document.createElement('div')
    cell.className = 'ip-slot' + (slot ? ' ip-slot-filled' : '')
    cell.dataset.index = String(index)
    cell.title = slot ? `${slotPath(slot)} [${slot.type}]` : `Ref ${index + 1} — Bild hierher ziehen`
    if (slot) {
      const img = document.createElement('img')
      img.src = thumbUrl(slot.type, slotPath(slot))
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
    slots[targetIndex] = slotFromPath(payload.path, payload.root)
  } else if (payload.type === 'files') {
    slots[targetIndex] = slotFromPath(payload.paths[0], payload.root)
  } else if (payload.type === 'slot') {
    if (payload.index === targetIndex) return
    const tmp = slots[targetIndex]
    slots[targetIndex] = slots[payload.index]
    slots[payload.index] = tmp
  }
  writeSlots(node, slots)
  renderSlots(node)
}

function assignToFirstEmpty(node, relativePath, root) {
  const slots = readSlots(node)
  const emptyIndex = slots.findIndex((slot) => slot === null)
  if (emptyIndex < 0) return
  slots[emptyIndex] = slotFromPath(relativePath, root)
  writeSlots(node, slots)
  renderSlots(node)
}

function attachMoveDrop(target, node, destinationSubfolder) {
  target.addEventListener('dragover', (event) => {
    if (!dragPayload || dragPayload.type === 'slot') return
    event.preventDefault()
    target.classList.add('ip-dragover')
  })
  target.addEventListener('dragleave', () => target.classList.remove('ip-dragover'))
  target.addEventListener('drop', (event) => {
    if (!dragPayload || dragPayload.type === 'slot') return
    event.preventDefault()
    event.stopPropagation()
    target.classList.remove('ip-dragover')
    const payload = dragPayload
    dragPayload = null
    const paths = payload.type === 'files' ? payload.paths : [payload.path]
    moveImages(node, paths, destinationSubfolder)
  })
}

function renderBreadcrumb(node) {
  const crumbEl = node.__ip.crumbEl
  crumbEl.innerHTML = ''
  const currentPath = node.__ip.currentPath || ''
  const rootButton = document.createElement('button')
  rootButton.className = 'ip-crumb'
  rootButton.textContent = node.__ip.rootName
  rootButton.title = `Zu ${node.__ip.rootName}/ wechseln (Bilder hierher ziehen zum Verschieben)`
  rootButton.addEventListener('click', () => enterFolder(node, ''))
  attachMoveDrop(rootButton, node, '')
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
    button.title = `Bilder hierher ziehen zum Verschieben nach ${accumulated}`
    const target = accumulated
    button.addEventListener('click', () => enterFolder(node, target))
    attachMoveDrop(button, node, target)
    crumbEl.appendChild(button)
  }
}

function renderGallery(node) {
  const galleryEl = node.__ip.galleryEl
  galleryEl.innerHTML = ''
  const root = node.__ip.rootName
  const currentPath = node.__ip.currentPath || ''
  const folders = childFolders(root, currentPath)
  const files = childFiles(node, root, currentPath)
  if (!folders.length && !files.length) {
    const empty = document.createElement('div')
    empty.className = 'ip-empty'
    empty.textContent = 'Keine Bilder oder Ordner in diesem Ordner.'
    galleryEl.appendChild(empty)
    return
  }
  for (const name of folders) {
    const folderPath = currentPath ? `${currentPath}/${name}` : name
    const card = document.createElement('div')
    card.className = 'ip-card ip-folder-card'
    card.dataset.folder = folderPath
    card.title = `${name} — Doppelklick zum Öffnen, Klick zum Auswählen, Bilder hierher ziehen zum Verschieben`
    card.innerHTML = `<div class="ip-folder-icon">📁</div><div class="ip-card-name">${escapeHtml(name)}</div>`
    card.addEventListener('click', (event) => {
      event.stopPropagation()
      const selected = node.__ip.selected
      const key = `${folderPath}/`
      if (event.ctrlKey || event.metaKey) {
        if (selected.has(key)) selected.delete(key)
        else selected.add(key)
      } else {
        selected.clear()
        selected.add(key)
      }
      updateSelectionDom(node)
    })
    card.addEventListener('dblclick', () => enterFolder(node, folderPath))
    attachMoveDrop(card, node, folderPath)
    galleryEl.appendChild(card)
  }
  for (const file of files) {
    const relativePath = file.relative_path
    const card = document.createElement('div')
    card.className = 'ip-card ip-image-card'
    card.dataset.path = relativePath
    card.title = `${relativePath} — auf Slot ziehen, auf Ordner ziehen zum Verschieben`
    card.draggable = true
    const img = document.createElement('img')
    img.src = thumbUrl(root, relativePath)
    img.loading = 'lazy'
    img.draggable = false
    const nameEl = document.createElement('div')
    nameEl.className = 'ip-card-name'
    nameEl.textContent = file.filename
    card.appendChild(img)
    card.appendChild(nameEl)
    card.addEventListener('click', (event) => {
      event.stopPropagation()
      const selected = node.__ip.selected
      if (event.ctrlKey || event.metaKey) {
        if (selected.has(relativePath)) selected.delete(relativePath)
        else selected.add(relativePath)
      } else {
        selected.clear()
        selected.add(relativePath)
      }
      updateSelectionDom(node)
    })
    card.addEventListener('dragstart', (event) => {
      const selected = node.__ip.selected
      const paths = selected.has(relativePath) ? [...selected] : [relativePath]
      dragPayload = { type: 'files', paths, root }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', paths.join('\n'))
    })
    card.addEventListener('dragend', () => { dragPayload = null })
    card.addEventListener('dblclick', () => assignToFirstEmpty(node, relativePath, root))
    galleryEl.appendChild(card)
  }
  updateSelectionDom(node)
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
  updateRootButtons(node)
  updateDeleteButton(node)
  node.__ip.upButton.disabled = !node.__ip.currentPath
}

function enterFolder(node, path) {
  node.__ip.currentPath = path || ''
  node.__ip.selected.clear()
  renderAll(node)
}

function goUp(node) {
  const currentPath = node.__ip.currentPath || ''
  if (!currentPath) return
  const slash = currentPath.lastIndexOf('/')
  enterFolder(node, slash >= 0 ? currentPath.slice(0, slash) : '')
}

function switchRoot(node, root) {
  if (node.__ip.rootName === root) return
  node.__ip.rootName = root
  node.__ip.currentPath = ''
  node.__ip.selected.clear()
  renderAll(node)
  ensureData(root).then(() => renderAll(node)).catch(() => {})
}

function toggleSort(node) {
  node.__ip.sortDir = node.__ip.sortDir === 'oldest' ? 'newest' : 'oldest'
  renderAll(node)
}

async function refreshData(node) {
  const root = node.__ip.rootName
  try {
    await ensureData(root, true)
  } catch {
    return
  }
  renderAll(node)
}

async function uploadFiles(node, fileList) {
  if (node.__ip.rootName !== 'input') return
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
    await ensureData('input', true)
    renderAll(node)
  } catch (error) {
    window.alert(`Upload fehlgeschlagen: ${error}`)
  }
}

function remapSlots(node, root, mapping) {
  const slots = readSlots(node)
  let changed = false
  slots.forEach((slot, index) => {
    if (!slot || slot.type !== root) return
    const path = slotPath(slot)
    if (mapping.has(path)) {
      slots[index] = slotFromPath(mapping.get(path), root)
      changed = true
    }
  })
  if (changed) writeSlots(node, slots)
}

async function moveImages(node, paths, destinationSubfolder) {
  if (!paths.length) return
  const root = node.__ip.rootName
  try {
    const response = await api.fetchApi('/image-conveyor-picker/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, relative_paths: paths, destination_subfolder: destinationSubfolder })
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok) {
      window.alert(json.error || 'Verschieben fehlgeschlagen.')
      return
    }
    const mapping = new Map((json.moved || []).map((entry) => [entry.from, entry.to]))
    remapSlots(node, root, mapping)
    node.__ip.selected.clear()
    await ensureData(root, true)
    renderAll(node)
  } catch (error) {
    window.alert(`Verschieben fehlgeschlagen: ${error}`)
  }
}

async function deleteSelected(node) {
  const selected = [...node.__ip.selected]
  const files = selected.filter((key) => !key.endsWith('/'))
  const folders = selected.filter((key) => key.endsWith('/')).map((key) => key.slice(0, -1))
  if (!files.length && !folders.length) return
  const root = node.__ip.rootName
  const parts = []
  if (files.length) parts.push(`${files.length} Bild(er)`)
  if (folders.length) parts.push(`${folders.length} Ordner inkl. Inhalt`)
  const ok = window.confirm(`${parts.join(' und ')} endgültig von der Festplatte löschen?`)
  if (!ok) return
  try {
    const response = await api.fetchApi('/image-conveyor-picker/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, relative_paths: files, relative_folders: folders })
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok) {
      window.alert(json.error || 'Löschen fehlgeschlagen.')
      return
    }
    const deletedFiles = new Set(json.deleted || [])
    const deletedFolders = json.deleted_folders || []
    const slots = readSlots(node)
    let changed = false
    slots.forEach((slot, index) => {
      if (!slot || slot.type !== root) return
      const path = slotPath(slot)
      const inDeletedFolder = deletedFolders.some((folder) => path === folder || path.startsWith(`${folder}/`))
      if (deletedFiles.has(path) || inDeletedFolder) {
        slots[index] = null
        changed = true
      }
    })
    if (changed) writeSlots(node, slots)
    node.__ip.selected.clear()
    await ensureData(root, true)
    renderAll(node)
  } catch (error) {
    window.alert(`Löschen fehlgeschlagen: ${error}`)
  }
}

async function createFolder(node) {
  const name = (window.prompt('Name des neuen Unterordners:') || '').trim()
  if (!name) return
  const root = node.__ip.rootName
  try {
    const response = await api.fetchApi('/image-conveyor-picker/mkdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, parent: node.__ip.currentPath || '', name })
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok) {
      window.alert(json.error || 'Ordner konnte nicht erstellt werden.')
      return
    }
    await ensureData(root, true)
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
      <button class="ip-root-btn ip-root-input active" data-root="input" title="Input-Ordner anzeigen">Input</button>
      <button class="ip-root-btn ip-root-output" data-root="output" title="Output-Ordner anzeigen">Output</button>
      <div class="ip-breadcrumb"></div>
      <button class="ip-newfolder" title="Neuen Unterordner erstellen">＋ Folder</button>
      <button class="ip-addimage" title="Bilder in diesen Ordner hochladen">＋ Image</button>
      <button class="ip-sort" title="Sortierung umschalten">Sort: Newest ↓</button>
      <button class="ip-delete ip-delete-btn" title="Ausgewählte Bilder endgültig löschen">🗑 Delete</button>
      <button class="ip-refresh" title="Liste neu laden">⟳</button>
      <input class="ip-file-input" type="file" accept="image/*" multiple style="display:none">
    </div>
    <div class="ip-gallery-wrap"><div class="ip-gallery"></div></div>
  `
  node.__ip = {
    domRoot: root,
    upButton: root.querySelector('.ip-up'),
    rootButtons: [...root.querySelectorAll('.ip-root-btn')],
    crumbEl: root.querySelector('.ip-breadcrumb'),
    slotsEl: root.querySelector('.ip-slots'),
    galleryWrap: root.querySelector('.ip-gallery-wrap'),
    galleryEl: root.querySelector('.ip-gallery'),
    sortButton: root.querySelector('.ip-sort'),
    deleteButton: root.querySelector('.ip-delete'),
    addImageButton: root.querySelector('.ip-addimage'),
    fileInput: root.querySelector('.ip-file-input'),
    currentPath: '',
    sortDir: 'newest',
    rootName: 'input',
    selected: new Set()
  }
  node.__ip.upButton.addEventListener('click', () => goUp(node))
  node.__ip.upButton.addEventListener('dragover', (event) => {
    if (!dragPayload || dragPayload.type === 'slot') return
    event.preventDefault()
    node.__ip.upButton.classList.add('ip-dragover')
  })
  node.__ip.upButton.addEventListener('dragleave', () => node.__ip.upButton.classList.remove('ip-dragover'))
  node.__ip.upButton.addEventListener('drop', (event) => {
    if (!dragPayload) return
    const payload = dragPayload
    dragPayload = null
    event.preventDefault()
    event.stopPropagation()
    node.__ip.upButton.classList.remove('ip-dragover')
    const paths = payload.type === 'files' ? payload.paths : [payload.path]
    const currentPath = node.__ip.currentPath || ''
    const slash = currentPath.lastIndexOf('/')
    moveImages(node, paths, slash >= 0 ? currentPath.slice(0, slash) : '')
  })
  for (const button of node.__ip.rootButtons) {
    button.addEventListener('click', () => switchRoot(node, button.dataset.root))
  }
  node.__ip.sortButton.addEventListener('click', () => toggleSort(node))
  node.__ip.deleteButton.addEventListener('click', () => deleteSelected(node))
  node.__ip.deleteButton.disabled = true
  root.querySelector('.ip-newfolder').addEventListener('click', () => createFolder(node))
  node.__ip.addImageButton.addEventListener('click', () => node.__ip.fileInput.click())
  node.__ip.fileInput.addEventListener('change', () => {
    const files = node.__ip.fileInput.files
    uploadFiles(node, files).finally(() => { node.__ip.fileInput.value = '' })
  })
  root.querySelector('.ip-refresh').addEventListener('click', () => refreshData(node))

  node.__ip.galleryEl.addEventListener('click', (event) => {
    if (event.target !== node.__ip.galleryEl) return
    node.__ip.selected.clear()
    updateSelectionDom(node)
  })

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
  ensureData('input').then(() => renderAll(node)).catch(() => {})
  const previousConfigure = node.onConfigure
  node.onConfigure = function (...args) {
    previousConfigure?.apply(this, args)
    requestAnimationFrame(() => renderAll(node))
  }
  const previousConnectionsChange = node.onConnectionsChange
  node.onConnectionsChange = function (type, index, connected, linkInfo, ioSlot) {
    previousConnectionsChange?.apply(this, arguments)
    if (type === 2) renderSlots(node)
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
