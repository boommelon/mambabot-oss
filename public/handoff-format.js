// Pure topic-slug and prompt-building helpers for AI handoff documents (zero DOM dependencies).

function todayStamp(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function slugifyHandoffTopic(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[/\\:*?"<>|#%^\0\r\n]+/g, ' ')
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'handoff';
}

export function buildHandoffTarget(dir, topic, now = new Date()) {
  const safeDir = String(dir || 'docs/handoffs').replace(/\/+$/, '');
  const date = todayStamp(now);
  const slug = slugifyHandoffTopic(topic);
  return { date, slug, filename: `${date}-${slug}.md`, relPath: `${safeDir}/${date}-${slug}.md` };
}

export function buildHandoffPrompt({
  topic,
  conversationTitle,
  dir,
  template,
  writeMemoryCard = false,
  memoryEnabled = true,
  isRemote = false,
  now = new Date(),
}) {
  const cleanTopic = String(topic || conversationTitle || '阶段交接').trim() || '阶段交接';
  const { date, slug, filename, relPath } = buildHandoffTarget(dir, cleanTopic, now);
  const filledTemplate = String(template || '')
    .replaceAll('{{topic}}', cleanTopic)
    .replaceAll('{{date}}', date)
    .replaceAll('{{conversation}}', conversationTitle || '当前对话');

  const lines = [
    `请根据我们当前对话的完整进展，在当前${isRemote ? '工作空间' : '项目'}目录下编写并保存一份交接文档，方便后续新对话、换账号或换模型的 AI 直接接手继续推进。`,
    '',
    `- **保存路径**：\`${relPath}\`（若上级目录不存在请先创建）`,
    '- **内容要求**：基于本次对话里实际核实过的代码、数据、命令与结论如实整理，去掉已废弃方案和无效弯路，保持信息高密度、可直接执行。',
    '- **安全红线**：严禁在交接文档中写入任何密码、API Key、访问令牌、私钥、Cookie、本地凭据正文或个人隐私信息；涉及配置时只写环境变量名或文件路径。',
  ];
  if (writeMemoryCard && memoryEnabled) {
    const cardId = `handoff-${date.replaceAll('-', '')}-${slug.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || 'note'}`;
    lines.push(`- **共享记忆入口**：写完文档后，请调用 \`assistant-tasks\` 的 \`memory_upsert\` 写入一条精简共享记忆卡（\`id: "${cardId}"\`，\`scope: "shared"\`，\`kind: "project"\`），正文只写一行入口：「接手「${cleanTopic}」先读 \`${relPath}\`」，不要把交接全文塞进记忆卡。`);
  }
  lines.push(
    '',
    '请按以下模板结构输出并写入文件：',
    '',
    '```markdown',
    filledTemplate,
    '```',
    '',
    `写完保存后，请在回复末尾附上可点击文件链接 [${filename}](${relPath})，并用 3 句话概括交接要点。`,
  );
  return { relPath, filename, prompt: lines.join('\n') };
}

export function buildResumePrompt(relPath) {
  return `请先完整阅读项目中的交接文档 \`${relPath}\`，核对其中提到的当前状态、关键文件与注意事项后，简短确认你已接手，并说明准备如何推进下一步。`;
}
