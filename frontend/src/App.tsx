import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

const STORAGE_KEY = 'mie_model_profiles_v1'

/** 与后端 model_presets 中「自定义」选项对应 */
const CUSTOM_MODEL = '__custom__'

export type ModelOption = {
  value: string
  label: string
  description?: string
}

export type SizeOption = { value: string; label: string }

const FALLBACK_MODEL_OPTIONS: { refine_models: ModelOption[]; image_models: ModelOption[] } = {
  refine_models: [
    { value: 'gpt-4o-mini', label: 'gpt-4o-mini（默认）', description: '离线或未加载后端列表时使用' },
    { value: 'gpt-4o', label: 'gpt-4o' },
  ],
  image_models: [{ value: 'dall-e-2', label: 'dall-e-2（默认）' }],
}

/** 与后端 DEFAULT_OUTPUT_SIZES 对齐（含 2K） */
const FALLBACK_OUTPUT_SIZES: SizeOption[] = [
  { value: '256x256', label: '256×256' },
  { value: '512x512', label: '512×512' },
  { value: '1024x1024', label: '1024×1024（常用）' },
  { value: '1536x1536', label: '1536×1536' },
  { value: '2048x2048', label: '2048×2048（2K 正方形）' },
  { value: '2048x1152', label: '2048×1152（2K 横屏 16∶9）' },
  { value: '1152x2048', label: '1152×2048（2K 竖屏 9∶16）' },
  { value: '2560x1440', label: '2560×1440（QHD，常称 2K 宽屏）' },
  { value: '1440x2560', label: '1440×2560（竖屏 QHD）' },
]

async function apiGet<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path)
    const text = await r.text()
    if (!r.ok) return null
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

type ModelDropdownProps = {
  id: string
  label: string
  options: ModelOption[]
  value: string
  onPick: (modelId: string) => void
  customPlaceholder?: string
}

function ModelDropdown({ id, label, options, value, onPick, customPlaceholder }: ModelDropdownProps) {
  const presetValues = useMemo(() => new Set(options.map((o) => o.value)), [options])
  const selectVal = presetValues.has(value) ? value : CUSTOM_MODEL

  return (
    <>
      <div className="row">
        <label className="lbl" htmlFor={id}>
          {label}
        </label>
        <select
          id={id}
          className="inp"
          value={selectVal}
          onChange={(e) => {
            const v = e.target.value
            if (v === CUSTOM_MODEL) {
              onPick(presetValues.has(value) ? '' : value)
            } else {
              onPick(v)
            }
          }}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value} title={o.description}>
              {o.label}
            </option>
          ))}
          <option value={CUSTOM_MODEL}>自定义…</option>
        </select>
      </div>
      {selectVal === CUSTOM_MODEL && (
        <div className="row">
          <label className="lbl" htmlFor={`${id}-custom`}>
            自定义模型 ID
          </label>
          <input
            id={`${id}-custom`}
            className="inp"
            value={value}
            onChange={(e) => onPick(e.target.value)}
            placeholder={customPlaceholder ?? '与网关文档一致'}
          />
        </div>
      )}
    </>
  )
}

export type ModelProfile = {
  id: string
  name: string
  base_url: string
  api_key: string
  refine_model: string
  image_model: string
}

const BUILTIN: ModelProfile[] = [
  {
    id: 'builtin-openai',
    name: 'OpenAI 官方（示例配置）',
    base_url: 'https://api.openai.com/v1',
    api_key: '',
    refine_model: 'gpt-4o-mini',
    image_model: 'dall-e-2',
  },
]

function loadStored(): ModelProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw) as ModelProfile[]
    if (!Array.isArray(arr)) return []
    return arr.map((p) => ({ ...p, api_key: '' }))
  } catch {
    return []
  }
}

function saveStored(list: ModelProfile[]) {
  const stripped = list.map(({ api_key: _, ...rest }) => rest)
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stripped))
}

function fileToBase64(file: File): Promise<{ b64: string; mime: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => {
      const s = r.result as string
      const mime = file.type || 'image/png'
      const parts = s.split(',')
      const b64 = parts.length > 1 ? parts[1]! : parts[0]!
      resolve({ b64, mime })
    }
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

function downloadB64(b64: string, mime: string, filename: string) {
  const a = document.createElement('a')
  a.href = `data:${mime};base64,${b64}`
  a.download = filename
  a.rel = 'noopener'
  a.click()
}

async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await r.text()
  if (!r.ok) {
    let msg = text || r.statusText
    try {
      const j = JSON.parse(text) as { detail?: string | unknown }
      if (typeof j.detail === 'string') msg = j.detail
      else if (Array.isArray(j.detail)) msg = JSON.stringify(j.detail)
    } catch {
      /* keep raw */
    }
    throw new Error(msg)
  }
  return JSON.parse(text) as T
}

export default function App() {
  const [profiles, setProfiles] = useState<ModelProfile[]>(() => [...BUILTIN, ...loadStored()])
  const [selectedId, setSelectedId] = useState<string>(BUILTIN[0]!.id)
  const [apiKeyOverride, setApiKeyOverride] = useState('')

  const [imageB64, setImageB64] = useState<string | null>(null)
  const [mime, setMime] = useState('image/png')
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)

  const [prompt, setPrompt] = useState('')
  const [refineFirst, setRefineFirst] = useState(true)
  const [useOpenAiEdits, setUseOpenAiEdits] = useState(true)
  const [size, setSize] = useState('1024x1024')

  const [outB64, setOutB64] = useState<string | null>(null)
  const [outMime, setOutMime] = useState('image/png')
  const [refinedText, setRefinedText] = useState<string | null>(null)

  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const [modalOpen, setModalOpen] = useState(false)
  const [formName, setFormName] = useState('')
  const [formBase, setFormBase] = useState('https://api.openai.com/v1')
  const [formRefine, setFormRefine] = useState('gpt-4o-mini')
  const [formImage, setFormImage] = useState('dall-e-2')

  const [customUrl, setCustomUrl] = useState('')
  const [useCustomEndpoint, setUseCustomEndpoint] = useState(false)

  const [modelOptions, setModelOptions] = useState<{
    refine_models: ModelOption[]
    image_models: ModelOption[]
    output_sizes?: SizeOption[]
  } | null>(null)

  const presetLists = modelOptions ?? FALLBACK_MODEL_OPTIONS
  const sizeOptions =
    modelOptions?.output_sizes && modelOptions.output_sizes.length > 0
      ? modelOptions.output_sizes
      : FALLBACK_OUTPUT_SIZES

  const active = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? BUILTIN[0]!,
    [profiles, selectedId],
  )

  const effectiveKey = apiKeyOverride || active.api_key

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploadDragOver, setUploadDragOver] = useState(false)

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const processImageFile = useCallback(async (f: File | undefined) => {
    if (!f) return
    if (!f.type.startsWith('image/')) {
      setErr('请上传图片文件（JPG / PNG / WebP / BMP 等）。')
      return
    }
    setErr(null)
    const { b64, mime: m } = await fileToBase64(f)
    setImageB64(b64)
    setMime(m)
    const url = URL.createObjectURL(f)
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return url
    })
  }, [])

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      ) {
        return
      }
      const items = e.clipboardData?.items
      if (!items?.length) return
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const f = items[i].getAsFile()
          if (f) {
            e.preventDefault()
            void processImageFile(f)
          }
          break
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [processImageFile])

  const openFilePicker = useCallback(() => {
    const input = fileInputRef.current
    if (!input) return
    input.value = ''
    input.click()
  }, [])

  const providerPayload = useCallback(
    (model: string) => ({
      base_url: active.base_url.trim(),
      api_key: effectiveKey.trim(),
      model: model.trim(),
    }),
    [active.base_url, effectiveKey],
  )

  const run = async () => {
    setErr(null)
    setRefinedText(null)
    if (!imageB64) {
      setErr('请先上传一张图片。')
      return
    }
    if (!prompt.trim()) {
      setErr('请填写修改要求。描述可以简短或模糊，可先勾选「智能澄清」让模型改写。')
      return
    }
    if (!active.base_url.trim()) {
      setErr('请填写 API Base URL（或在「添加模型配置」中保存）。')
      return
    }
    if (!effectiveKey.trim()) {
      setErr('请填写 API Key（或通过环境变量在服务端配置，见说明）。')
      return
    }

    setLoading(true)
    setOutB64(null)
    try {
      if (useCustomEndpoint && customUrl.trim()) {
        const res = await apiPost<{ image_base64: string; mime_type?: string }>('/api/custom-edit', {
          image_base64: imageB64,
          mime_type: mime,
          prompt: prompt.trim(),
          endpoint_url: customUrl.trim(),
          api_key: effectiveKey.trim(),
        })
        setOutB64(res.image_base64)
        setOutMime(res.mime_type || 'image/png')
        return
      }

      if (refineFirst) {
        const res = await apiPost<{
          refined_prompt?: string | null
          image_base64: string
          mime_type?: string
        }>('/api/pipeline', {
          image_base64: imageB64,
          mime_type: mime,
          user_prompt: prompt.trim(),
          refine_provider: providerPayload(active.refine_model),
          edit_provider: providerPayload(active.image_model),
          use_openai_images_edits: useOpenAiEdits,
          size,
        })
        if (res.refined_prompt) setRefinedText(res.refined_prompt)
        setOutB64(res.image_base64)
        setOutMime(res.mime_type || 'image/png')
      } else {
        const res = await apiPost<{ image_base64: string; mime_type?: string }>('/api/edit-image', {
          image_base64: imageB64,
          mime_type: mime,
          prompt: prompt.trim(),
          provider: providerPayload(active.image_model),
          use_openai_images_edits: useOpenAiEdits,
          size,
        })
        setOutB64(res.image_base64)
        setOutMime(res.mime_type || 'image/png')
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  const addProfile = () => {
    const name = formName.trim() || '自定义配置'
    const id = `custom-${Date.now()}`
    const p: ModelProfile = {
      id,
      name,
      base_url: formBase.trim() || 'https://api.openai.com/v1',
      api_key: '',
      refine_model: formRefine.trim() || 'gpt-4o-mini',
      image_model: formImage.trim() || 'dall-e-2',
    }
    const customs = profiles.filter((x) => !BUILTIN.some((b) => b.id === x.id))
    const next = [...BUILTIN, ...customs, p]
    setProfiles(next)
    saveStored([...customs, p])
    setSelectedId(id)
    setModalOpen(false)
  }

  useEffect(() => {
    const customs = profiles.filter((p) => !BUILTIN.some((b) => b.id === p.id))
    saveStored(customs)
  }, [profiles])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const data = await apiGet<{
        refine_models: ModelOption[]
        image_models: ModelOption[]
        output_sizes?: SizeOption[]
      }>('/api/model-options')
      if (
        cancelled ||
        !data?.refine_models?.length ||
        !data?.image_models?.length
      ) {
        return
      }
      setModelOptions(data)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <>
      <header className="app-header">
        <h1>多模态图片编辑</h1>
        <p className="lead">
          上传图片并描述修改意图；若描述不够准确，可开启「智能澄清」先由视觉模型改写要求，再调用图像接口生成结果图并下载。
        </p>
      </header>

      <div className="layout-main">
        <section className="panel panel-image">
          <h2>图片</h2>
          <input
            ref={fileInputRef}
            type="file"
            className="sr-only"
            accept="image/jpeg,image/png,image/webp,image/bmp,image/gif,.jpg,.jpeg,.png,.webp,.bmp"
            aria-hidden
            tabIndex={-1}
            onChange={(e) => {
              void processImageFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <div
            className={
              'upload-zone' +
              (uploadDragOver ? ' upload-zone--active' : '') +
              (previewUrl ? ' upload-zone--has-image' : '')
            }
            role="button"
            tabIndex={0}
            aria-label={previewUrl ? '点击或拖拽更换图片' : '点击或拖拽上传一张图片'}
            onClick={() => openFilePicker()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                openFilePicker()
              }
            }}
            onDragEnter={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setUploadDragOver(true)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setUploadDragOver(true)
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              e.stopPropagation()
              const next = e.relatedTarget as Node | null
              if (next && e.currentTarget.contains(next)) return
              setUploadDragOver(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setUploadDragOver(false)
              const f = e.dataTransfer.files?.[0]
              void processImageFile(f)
            }}
          >
            {previewUrl ? (
              <>
                <img src={previewUrl} alt="上传预览" className="upload-zone__preview" />
                <span className="upload-zone__replace-hint">点击或拖拽更换图片</span>
              </>
            ) : (
              <div className="upload-zone__empty">
                <svg
                  className="upload-zone__icon"
                  width="48"
                  height="48"
                  viewBox="0 0 24 24"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden
                >
                  <path
                    d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <p className="upload-zone__title">拖拽图片到此处上传</p>
                <p className="upload-zone__sub">点击此区域选择一张图片，支持 2K 等高分辨率</p>
                <p className="upload-zone__fmt">支持 JPG / PNG / WebP / BMP；可粘贴剪贴板中的图片</p>
              </div>
            )}
          </div>
        </section>

        <section className="panel panel-model">
          <h2>模型与密钥</h2>
          <div className="row">
            <label className="lbl" htmlFor="profile">
              配置方案
            </label>
            <select
              id="profile"
              className="inp"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="row">
            <label className="lbl" htmlFor="base">
              Base URL
            </label>
            <input
              id="base"
              className="inp"
              value={active.base_url}
              onChange={(e) =>
                setProfiles((ps) =>
                  ps.map((p) => (p.id === active.id ? { ...p, base_url: e.target.value } : p)),
                )
              }
            />
          </div>
          <div className="row">
            <label className="lbl" htmlFor="key">
              API Key
            </label>
            <input
              id="key"
              className="inp"
              type="password"
              autoComplete="off"
              placeholder="在此输入或依赖服务端环境变量"
              value={apiKeyOverride}
              onChange={(e) => setApiKeyOverride(e.target.value)}
            />
          </div>
          <ModelDropdown
            id="refinem"
            label="澄清用模型"
            options={presetLists.refine_models}
            value={active.refine_model}
            onPick={(next) =>
              setProfiles((ps) =>
                ps.map((p) => (p.id === active.id ? { ...p, refine_model: next } : p)),
              )
            }
          />
          <p className="hint hint-tight">
            澄清模型：仅在勾选「智能澄清」时调用。须为<strong>支持看图</strong>的对话模型（
            <code className="inline">/v1/chat/completions</code>
            ）。选项由后端配置，可选「自定义」填写网关上的模型 ID。
          </p>
          <ModelDropdown
            id="imgm"
            label="出图用模型"
            options={presetLists.image_models}
            value={active.image_model}
            onPick={(next) =>
              setProfiles((ps) =>
                ps.map((p) => (p.id === active.id ? { ...p, image_model: next } : p)),
              )
            }
          />
          <div className="row">
            <button type="button" className="btn btn-ghost" onClick={() => setModalOpen(true)}>
              添加模型配置
            </button>
          </div>
          <p className="hint">
            需兼容 OpenAI 格式的 <code className="inline">/v1/chat/completions</code>（澄清）与{' '}
            <code className="inline">/v1/images/edits</code>（默认出图）。其它网关请关闭「OpenAI
            图像编辑」或改用下方自定义 JSON 接口。
          </p>
        </section>

        <section className="panel panel-prompt">
          <h2>修改要求</h2>
          <textarea
            className="inp prompt-textarea"
            placeholder="例如：让天空更蓝一点、去掉右下角的水印、改成卡通风格……（可以写得简短或模糊）"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="row" style={{ marginTop: 12 }}>
            <label className="chk">
              <input
                type="checkbox"
                checked={refineFirst}
                onChange={(e) => setRefineFirst(e.target.checked)}
                disabled={useCustomEndpoint}
              />
              智能澄清修改要求（结合图片把话说明白，再出图）
            </label>
          </div>
          <div className="row">
            <label className="chk">
              <input
                type="checkbox"
                checked={useOpenAiEdits}
                onChange={(e) => setUseOpenAiEdits(e.target.checked)}
                disabled={useCustomEndpoint}
              />
              使用 OpenAI「图像编辑」接口（multipart /images/edits）
            </label>
          </div>
          {!useOpenAiEdits && !useCustomEndpoint && (
            <p className="hint">
              关闭后将走「纯对话」路径：仅当厂商在回复里返回内嵌图片（如 base64）时才能解析出图，多数网关不适用。
            </p>
          )}
          <div className="row">
            <label className="lbl" htmlFor="size">
              尺寸
            </label>
            <select
              id="size"
              className="inp"
              value={size}
              onChange={(e) => setSize(e.target.value)}
              disabled={!useOpenAiEdits || useCustomEndpoint}
            >
              {!sizeOptions.some((o) => o.value === size) && (
                <option value={size}>当前：{size}</option>
              )}
              {sizeOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {useOpenAiEdits && !useCustomEndpoint && (
            <p className="hint hint-tight">
              2K 等尺寸需<strong>出图模型/网关</strong>支持；若返回错误，可改用
              <code className="inline">gpt-image-1</code> 等或退回 1024。
            </p>
          )}

          <details className="adv">
            <summary>自定义 JSON 接口（高级）</summary>
            <p className="hint" style={{ marginTop: 10 }}>
              POST 到您自己的 URL，请求体含 <code className="inline">image_base64</code>、
              <code className="inline">mime_type</code>、<code className="inline">prompt</code>
              ；响应需含 <code className="inline">image_base64</code> 或 <code className="inline">url</code>。
            </p>
            <div className="row" style={{ marginTop: 10 }}>
              <label className="chk">
                <input
                  type="checkbox"
                  checked={useCustomEndpoint}
                  onChange={(e) => setUseCustomEndpoint(e.target.checked)}
                />
                启用自定义接口（将忽略上方澄清与 OpenAI 图像编辑选项）
              </label>
            </div>
            <input
              className="inp"
              style={{ marginTop: 8 }}
              placeholder="https://example.com/your/image/edit"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              disabled={!useCustomEndpoint}
            />
          </details>

          <div className="row" style={{ marginTop: 16 }}>
            <button type="button" className="btn" onClick={run} disabled={loading}>
              {loading ? '处理中…' : '生成结果'}
            </button>
          </div>
          {err && <div className="error">{err}</div>}
          {refinedText && (
            <div className="ok">
              澄清后的指令：
              <br />
              {refinedText}
            </div>
          )}
        </section>

        <section className="panel panel-result">
          <h2>结果</h2>
          <div className="preview-wrap">
            {outB64 ? (
              <img src={`data:${outMime};base64,${outB64}`} alt="生成结果" />
            ) : (
              <span className="placeholder">生成后将显示于此</span>
            )}
          </div>
          {outB64 && (
            <div className="row" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => downloadB64(outB64, outMime, 'edited.png')}
              >
                下载图片
              </button>
            </div>
          )}
        </section>
      </div>

      {modalOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => e.target === e.currentTarget && setModalOpen(false)}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
            <h2 id="modal-title">添加模型配置</h2>
            <p className="hint">保存时不写入 API Key；密钥请在主界面单独输入。</p>
            <div className="field">
              <label htmlFor="fname">显示名称</label>
              <input
                id="fname"
                className="inp"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="例如：公司内网网关"
              />
            </div>
            <div className="field">
              <label htmlFor="fbase">Base URL</label>
              <input
                id="fbase"
                className="inp"
                value={formBase}
                onChange={(e) => setFormBase(e.target.value)}
              />
              <small>需包含可访问的 /v1，例如 https://api.openai.com/v1</small>
            </div>
            <div className="field">
              <ModelDropdown
                id="modal-refinem"
                label="澄清用模型"
                options={presetLists.refine_models}
                value={formRefine}
                onPick={setFormRefine}
              />
            </div>
            <div className="field">
              <ModelDropdown
                id="modal-imgm"
                label="出图用模型"
                options={presetLists.image_models}
                value={formImage}
                onPick={setFormImage}
              />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setModalOpen(false)}>
                取消
              </button>
              <button type="button" className="btn" onClick={addProfile}>
                保存并选用
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
