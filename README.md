# 多模态图片编辑（MultimodalImageEditor）

位于 `D:\MultimodalImageEditor`，与 `PDFImageCutter` 同级。通过浏览器上传图片，用多模态大模型理解「修改要求」（支持先澄清再出图），并生成可下载的结果图。

## 功能概览

- **网页端**：上传图片、填写修改意图、一键生成与下载。
- **智能澄清**：当用户描述简短或模糊时，可先用视觉模型结合图像内容，把要求改写成更清晰的可执行指令，再调用图像接口（默认：`/v1/images/edits`）。
- **模型配置**：内置示例方案；可通过「添加模型配置」保存 **Base URL、澄清模型名、出图模型名**（不保存 API Key）；密钥在页面单独输入或使用服务端环境变量。
- **高级**：可对接自建 **JSON HTTP 接口**（请求体含 `image_base64`、`mime_type`、`prompt`；响应含 `image_base64` 或 `url`）。

## 环境要求

- Python 3.10+
- Node.js 18+（用于前端构建与开发服务器）

## 后端

```bash
cd backend
pip install -r requirements.txt
copy .env.example .env
# 可选：在 .env 中填写 OPENAI_API_KEY，供未在页面填写密钥时使用
python -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

开发环境下默认允许 `http://localhost:5173` 跨域；可在 `.env` 中修改 `CORS_ORIGINS`。

## 前端

```bash
cd frontend
npm install
npm run dev
```

浏览器打开终端提示的本地地址（一般为 `http://localhost:5173`）。开发时 Vite 已将 `/api` 代理到 `http://127.0.0.1:8000`，请保持后端已启动。

生产构建：

```bash
cd frontend
npm run build
```

将 `frontend/dist` 交由任意静态服务器托管，并确保反向代理将 `/api` 指到 FastAPI 服务。

## 默认接口说明（OpenAI 兼容）

- **澄清**：`POST {base}/v1/chat/completions`，多模态消息（文本 + 图片）。
- **出图（默认勾选）**：`POST {origin}/v1/images/edits`，`multipart/form-data`（与 OpenAI 官方一致）。

若您的网关不支持 `images/edits`，可取消「使用 OpenAI 图像编辑接口」尝试对话路径（仅当响应中内嵌 base64 图片时可用），或使用「自定义 JSON 接口」对接自有服务。

## 图片与模型注意点

- 后端会使用 Pillow 将上传图整理为适合编辑的 PNG（含居中垫成正方形等），以兼容常见「图像编辑」接口限制。
- **用户输入可能不准确**：建议开启「智能澄清」；若仍不满意，可直接在文本框中写更具体的风格、区域与保留内容。

## 项目结构

```
MultimodalImageEditor/
  backend/        FastAPI 服务
  frontend/       Vite + React + TypeScript 网页
  README.md
```
