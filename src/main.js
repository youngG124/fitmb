import './style.css'

const TARGET_MIN = 19 * 1024 * 1024
const TARGET_MAX = 20 * 1024 * 1024

const app = document.querySelector('#app')

app.innerHTML = `
  <div class="container">
    <header>
      <h1>FitMB</h1>
      <p class="subtitle">네이버 카페·블로그 20MB 제한에<br>화질 손해 없이 딱 맞춰 압축합니다</p>
    </header>

    <div id="drop-zone" class="drop-zone" role="button" tabindex="0" aria-label="사진 파일 업로드 영역">
      <div class="drop-zone__inner">
        <svg class="drop-icon" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="8" y="16" width="48" height="36" rx="4" stroke="currentColor" stroke-width="2.5"/>
          <circle cx="22" cy="28" r="4" stroke="currentColor" stroke-width="2.5"/>
          <path d="M8 44 L20 32 L30 42 L40 34 L56 44" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>
          <path d="M32 8 L32 28 M26 14 L32 8 L38 14" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <p class="drop-label">여기에 사진을 드래그하거나</p>
        <label class="btn-upload" for="file-input">
          파일 선택
          <input id="file-input" type="file" accept="image/*" multiple hidden />
        </label>
        <p class="drop-hint">JPG · PNG · WebP 지원 &nbsp;·&nbsp; 여러 장 동시 가능 &nbsp;·&nbsp; 파일이 서버에 저장되지 않습니다</p>
      </div>
    </div>

    <ul id="file-list" class="file-list" aria-live="polite"></ul>
  </div>

  <footer class="footer">
    <span>© 2026 FitMB</span>
    <span class="footer-sep">·</span>
    <a href="mailto:newyoung124@naver.com">newyoung124@naver.com</a>
    <span class="footer-sep">·</span>
    <span>v1.0.2</span>
  </footer>
`

const dropZone = document.getElementById('drop-zone')
const fileInput = document.getElementById('file-input')
const fileList = document.getElementById('file-list')

dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over') })
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'))
dropZone.addEventListener('drop', (e) => { e.preventDefault(); dropZone.classList.remove('drag-over'); handleFiles([...e.dataTransfer.files]) })
dropZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click() })
fileInput.addEventListener('change', () => { handleFiles([...fileInput.files]); fileInput.value = '' })

function handleFiles(files) {
  files.filter((f) => f.type.startsWith('image/')).forEach(processFile)
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
  return (bytes / 1024).toFixed(1) + ' KB'
}

// ── Canvas helpers ──────────────────────────────────────────────────

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지 로드 실패')) }
    img.src = url
  })
}

function drawToBlob(img, mime, quality, scale = 1) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return reject(new Error('Canvas context 생성 실패'))
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Blob 생성 실패'))
    }, mime, quality)
  })
}

// Output MIME: WebP for PNG (preserves quality control), JPEG for everything else
function getOutputMime(file) {
  if (file.type === 'image/webp') return 'image/webp'
  if (file.type === 'image/png') return 'image/webp'
  return 'image/jpeg'
}

// ── Core: binary search to target [TARGET_MIN, TARGET_MAX] ──────────
//
// Phase 0: scale dimensions down if quality=0.01 still exceeds 20MB
// Phase 1: binary-search quality → highest quality whose size ≤ 20MB
// Phase 2: if Phase 1 result < 19MB, the encoder jumped over the range.
//          Fix: lock quality at the just-over-20MB value (qHi) and
//          binary-search scale downward until qHi fits within 20MB.
//          This lands us as close to 20MB as possible.

async function compressToTarget(file, onProgress) {
  if (file.size <= TARGET_MAX) {
    onProgress(100)
    return { blob: file, status: 'already_small' }
  }

  const mime = getOutputMime(file)
  const img = await loadImage(file)
  let scale = 1.0

  // Phase 0: scale down if quality=0.01 still > 20MB
  onProgress(5)
  let minBlob = await drawToBlob(img, mime, 0.01)
  if (minBlob.size > TARGET_MAX) {
    let lo = 0.01, hi = 1.0
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2
      minBlob = await drawToBlob(img, mime, 0.01, mid)
      onProgress(5 + Math.round((i / 10) * 15))
      if (minBlob.size <= TARGET_MAX) hi = mid
      else lo = mid
    }
    scale = hi
  }
  onProgress(20)

  // Phase 1: smart probe + binary search
  // JPEG size scales roughly as quality², so sqrt(ratio) is a good starting estimate.
  // For typical 26MB → 20MB: sqrt(20/26) ≈ 0.88 → lands near target on first try.
  const qEst = Math.min(0.95, Math.max(0.08, Math.sqrt(TARGET_MAX / file.size)))
  let best = null

  onProgress(28)
  const probeBlob = await drawToBlob(img, mime, qEst, scale)
  onProgress(38)

  let qLo, qHi
  if (probeBlob.size <= TARGET_MAX) {
    best = probeBlob
    qLo = qEst
    qHi = Math.min(0.99, qEst + (1 - qEst) * 0.6)
  } else {
    qLo = 0.01
    qHi = qEst
  }

  // 8 iterations — range is already narrow after the probe
  for (let i = 0; i < 8; i++) {
    const mid = (qLo + qHi) / 2
    const blob = await drawToBlob(img, mime, mid, scale)
    onProgress(38 + Math.round((i / 8) * 27))
    if (blob.size <= TARGET_MAX) {
      best = blob
      qLo = mid
    } else {
      qHi = mid
    }
  }

  if (!best) best = minBlob

  // Phase 2: result < 19MB means encoder skipped the 19~20MB zone.
  // qHi quality at current scale → >20MB.
  // Find scale slightly smaller so qHi quality lands in ≤20MB.
  if (best.size < TARGET_MIN) {
    let sLo = 0.01, sHi = scale
    for (let i = 0; i < 14; i++) {
      const mid = (sLo + sHi) / 2
      const blob = await drawToBlob(img, mime, qHi, mid)
      onProgress(65 + Math.round((i / 14) * 32))
      if (blob.size <= TARGET_MAX) {
        if (blob.size > best.size) best = blob
        sLo = mid  // can go larger scale?
      } else {
        sHi = mid  // too big, reduce scale
      }
    }
  }

  onProgress(100)

  const status = best.size >= TARGET_MIN ? 'in_range' : 'below_target'
  return { blob: best, status }
}

// ── Per-file UI ─────────────────────────────────────────────────────

async function processFile(file) {
  const id = `f-${Date.now()}-${Math.random().toString(36).slice(2)}`

  const li = document.createElement('li')
  li.className = 'file-item'
  li.id = id
  li.innerHTML = `
    <div class="file-info">
      <span class="file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span>
      <span class="file-size-orig">${formatBytes(file.size)}</span>
    </div>
    <div class="file-status">
      <div class="progress-bar"><div class="progress-fill" style="width:0%"></div></div>
      <span class="status-text">준비 중…</span>
    </div>
  `
  fileList.appendChild(li)

  const fill = li.querySelector('.progress-fill')
  const statusText = li.querySelector('.status-text')

  function onProgress(pct) {
    fill.style.width = pct + '%'
    if (pct < 100) statusText.textContent = `탐색 중… ${pct}%`
  }

  try {
    const { blob, status } = await compressToTarget(file, onProgress)

    fill.classList.add('done')

    if (status === 'already_small') {
      statusText.textContent = `이미 ${formatBytes(file.size)} — 압축 불필요`
      addDownload(li, file, file.name)
      return
    }

    const reduction = (((file.size - blob.size) / file.size) * 100).toFixed(1)

    statusText.innerHTML = `
      <span class="size-before">${formatBytes(file.size)}</span>
      <span class="arrow">→</span>
      <span class="size-after">${formatBytes(blob.size)}</span>
      <span class="reduction">(${reduction}% 감소)</span>
    `

    const outName = renameOutput(file.name, getOutputMime(file))
    addDownload(li, blob, outName)
  } catch (err) {
    fill.classList.add('error')
    statusText.textContent = '오류: ' + (err.message || '압축 실패')
  }
}

function renameOutput(originalName, mime) {
  const base = originalName.replace(/\.[^.]+$/, '')
  const ext = mime === 'image/webp' ? '.webp' : '.jpg'
  const wasPng = originalName.toLowerCase().endsWith('.png')
  // only rename if format actually changed
  if (wasPng && mime === 'image/webp') return base + '_compressed.webp'
  if (!originalName.toLowerCase().endsWith('.jpg') && !originalName.toLowerCase().endsWith('.jpeg') && mime === 'image/jpeg') return base + '_compressed.jpg'
  return base + '_compressed' + (originalName.match(/\.[^.]+$/) || [''])[0]
}

function addDownload(li, blob, name) {
  const url = URL.createObjectURL(blob)
  const btn = document.createElement('a')
  btn.href = url
  btn.download = name
  btn.className = 'btn-download'
  btn.textContent = '다운로드'
  btn.addEventListener('click', () => setTimeout(() => URL.revokeObjectURL(url), 15000))
  li.appendChild(btn)
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
