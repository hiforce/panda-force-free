import { stripSessionSkillContext } from "./session-skills.js";

// This reserved application context travels with native input, including queued turns.
const workspaces = () =>
  /(?:\r?\n|[ \t]+)?<panda_attachment_workspace>\r?\n([\s\S]*?)\r?\n[ \t]*<\/panda_attachment_workspace>/g;
const generatedWorkspace =
  /^[ \t]*(?:PandaForce application context:|PandaForce could not prepare a validated, writable shared attachment directory)/;

export function stripAttachmentWorkspaceContext(text: unknown) {
  return String(text || "").replace(workspaces(), (block, body: string, offset: number, source: string) => {
    if (generatedWorkspace.test(body)) return "";
    const end = offset + block.length;
    return (offset === 0 || block.startsWith("\n") || block.startsWith("\r\n")) &&
      (end === source.length || /^\r?\n/.test(source.slice(end)))
      ? ""
      : block;
  });
}

// Native previews and older sidebar caches may truncate the reserved context block.
export function stripAttachmentWorkspacePreview(text: unknown) {
  return stripAttachmentWorkspaceContext(text).replace(
    /(?:(?:^|\r?\n)<panda_attachment_workspace>(?:\r?\n|$)|[ \t]*<panda_attachment_workspace>\r?\nPandaForce (?:application context:|could not prepare))[\s\S]*$/,
    "",
  );
}

const workspacePath = /(?:^|[\s\x60"'/\\])attachments[/\\](?:input|work|output)[/\\]/iu;
const attachmentReference =
  /\b(?:attached (?:file|image|document|photo|scan|spreadsheet)|previous attachment)\b|(?:上傳的|上传的|附上的|上一(?:個|个|份|張|张)|剛才的|刚才的|這份|这份|這張|这张|這個|这个|該|该)\s*(?:附件|圖片|图片|檔案|文件|掃描|扫描|文檔|文档)/iu;
const downloadLinkRequest =
  /\b(?:(?:where|what)(?:'s| is)\s+(?:the|my|our|this)|(?:have|get|find|open|share|show|give|provide|send|create|generate|copy|check|fix)(?:\s+(?:me|us|with|a|the|my|our|this|that|another|new|latest|updated|working|valid)){0,6})\s+download link\b|(?:给我|給我|畀我|发给我|發給我|發畀我|帮我找|幫我找|提供)\s*(?:一下|一個|一个|這個|这个)?\s*(?:下载链接|下載連結|下載鏈接)|(?:下载链接|下載連結|下載鏈接)\s*(?:呢|在哪|喺邊|(?:发给|發給|發畀|给|給|畀)我)/iu;
const englishFileRequest =
  /\b(?:attach|deliver|download|export|convert|generate|create|make|save|render|send|produce|return)\b[^\n.!?;]{0,80}\b(?:downloadable|pdf|docx|xlsx|pptx|csv|txt|png|jpe?g|svg|zip(?: archive)?|screenshot|spreadsheet|powerpoint|(?:markdown|word|image|audio|video|text|output) (?:file|document)|presentation|slide(?:s| deck)?|audio|video|recording|podcast|mp3|wav|mp4|webm|(?:a|the|this) file)\b/iu;
const chineseFileRequest =
  /(?:導出|导出|匯出|生成|製作|制作|轉成|转成|另存|保存|下載|下载|交付|處理|处理|檢查|检查|打開|打开|查看|分析|讀取|读取|使用)[^\n。！？；]{0,36}(?:附件|圖片|图片|截圖|截图|圖檔|图档|表格檔|表格文件|工作簿|可下載|可下载|下載連結|下载链接|PDF|DOCX|XLSX|PPTX|CSV|TXT|PNG|JPE?G|SVG|PowerPoint|PPT|幻[燈灯]片|簡報|简报|演示文稿|音[頻频]|錄音|录音|[視视][頻频]|影片|MP3|WAV|MP4|WEBM|Word\s*(?:文件|檔案|文檔|文档)|Markdown\s*(?:文件|檔案|文檔|文档)|ZIP|壓縮檔|压缩包)/iu;
// Drawing requests normally omit an extension; still prepare the shared output directory.
const drawingRequest =
  /(?:作[畫画]|[畫画繪绘做生][圖图])|(?:[畫画做]|繪製|绘制|製作|制作|生成)[^\n。！？；]{0,30}(?:圖|图|畫|画|海報|海报|插畫|插画|示意|時間軸|时间轴)|\b(?:draw|paint|illustrate|sketch|design|create|make|render)\b[^\n.!?;]{0,80}\b(?:image|picture|illustration|diagram|infographic|poster|chart|graph|timeline)\b/iu;
const noFileRequested = /(?:不必|不用|不要|不需要|无需|無須|請勿|请勿|\b(?:do not|don't|no need to|without)\b)/iu;

export function needsAttachmentWorkspace({
  text = "",
  hasAttachments = false,
  runtimeChanged = false,
}: {
  text?: string;
  hasAttachments?: boolean;
  runtimeChanged?: boolean;
}) {
  if (hasAttachments || runtimeChanged) return true;
  return stripSessionSkillContext(stripAttachmentWorkspaceContext(text))
    .split(/[\n。！？!?，,；;]/u)
    .some(
      (clause) =>
        !noFileRequested.test(clause) &&
        (workspacePath.test(clause) ||
          attachmentReference.test(clause) ||
          downloadLinkRequest.test(clause) ||
          englishFileRequest.test(clause) ||
          chineseFileRequest.test(clause) ||
          drawingRequest.test(clause)),
    );
}

interface AttachmentWorkspacePaths {
  input: string;
  work: string;
  output: string;
  marker: string;
  markerId: string;
}
export function attachmentWorkspaceContext({ input, work, output, marker, markerId }: AttachmentWorkspacePaths) {
  return `<panda_attachment_workspace>
PandaForce application context: downloads are served by the PandaForce web service, which may run in a container with a different filesystem from your execution tools. A file existing in your execution environment alone does not make it downloadable. Use these shared attachment directories for this session.
Input directory: ${JSON.stringify(input)}
Processing directory: ${JSON.stringify(work)}
Output directory: ${JSON.stringify(output)}
Shared workspace marker: ${JSON.stringify(marker)}; expected id: ${JSON.stringify(markerId)}
Before processing attachments, read the existing workspace marker and verify its id. If it is missing or different, report that the engine and web service do not share this workspace; do not create a replacement marker or promise a download from a private filesystem.
Preserve uploaded originals. Use the processing directory for intermediate files and the output directory for generated deliverables, unless the user specifies another shared workspace location. Ordinary repository edits stay in their intended project paths.
For authored documents, default to the current session working directory. Honor a user-specified file or directory, resolving relative paths against that working directory (for example docs/prd/requirements.md). An explicitly requested project must be resolved to an authorized destination; ask when the target is ambiguous. Preserve existing files unless replacement was requested, and report the verified saved path and document link.
Before calling view_image or returning a generated image for visual inspection, copy it into the processing directory and use that shared path. Tool image previews also need files visible to the web service; private temporary paths are not durable previews.
Files created outside the shared workspace by tools must be copied into the output directory before delivery. Do not assume /mnt/data, a container's /tmp, or a sandbox: prefix makes a file available to PandaForce.
Before returning an attachment, verify that the output exists. Link to its absolute workspace path and preserve the original filename where possible.
For all generated deliverables (including presentations, documents, spreadsheets, audio, video and archives), include a Markdown download link to the verified absolute workspace path. For images, include a Markdown image preview and a Markdown download link to the verified absolute output path. Do not return only a plain-text or inline-code path.
For creative work, first check whether panda-tools is available in your actual execution environment. When present, its reviewed Office, PDF/OCR, fonts, Node and Python tools are already installed: use panda-tools doctor, panda-tools fonts, or panda-tools resolve <package> to locate them before installing anything. Node CommonJS uses NODE_PATH; for ESM, use createRequire or import the absolute entry returned by panda-tools resolve. A module lookup failure from a different working directory does not by itself mean the package needs installing.
Use a separate writable LibreOffice UserInstallation profile for each concurrent headless conversion. Keep temporary conversion files in the processing directory and deliver verified outputs through the shared output directory.
</panda_attachment_workspace>`;
}

export function unavailableAttachmentWorkspaceContext() {
  return `<panda_attachment_workspace>
PandaForce could not prepare a validated, writable shared attachment directory for this session. Conversation and ordinary repository work can continue. Before processing or delivering attachments, resolve the working-directory access or shared-mount configuration. Do not substitute /mnt/data or a private temporary directory and promise a downloadable file.
</panda_attachment_workspace>`;
}
