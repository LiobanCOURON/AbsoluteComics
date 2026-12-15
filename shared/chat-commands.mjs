/**
 * Pure parser and workflow selector for direct chat slash commands
 * (`/generate ...` and `/edit ...`) that bypass the LLM and send the user's
 * prompt straight to Qwen 2.1 via ComfyUI.
 */

export function parseChatSlashCommand(rawMessage) {
  const text = String(rawMessage || '').trim();
  if (!text.startsWith('/')) return null;
  const match = text.match(/^\/(generate|edit)\b[:\s]*([\s\S]*)$/i);
  if (!match) return null;
  return {
    command: match[1].toLowerCase(),
    prompt: String(match[2] || '').trim(),
  };
}

/**
 * Picks the best Qwen 2.1 ComfyUI workflow id for a direct `/generate` (T2I)
 * or `/edit` (I2I) command, returning `undefined` when no Qwen workflow is
 * present so `generatePanelImageWithComfy` falls back to configured defaults.
 */
export function resolveDirectQwenWorkflowId(availableWorkflows, comfyConfig, command) {
  const available = (Array.isArray(availableWorkflows) ? availableWorkflows : []).filter(
    (w) => w && !w.error
  );
  const labelOf = (w) => `${w.id || ''} ${w.name || ''}`;
  const isQwen21 = (w) => /qwen.*(2\.?1|21)/i.test(labelOf(w));
  const isQwen = (w) => /qwen/i.test(labelOf(w));

  if (command === 'edit') {
    const wantedI2i = comfyConfig?.defaultI2iWorkflowId
      ? available.find((w) => w.id === comfyConfig.defaultI2iWorkflowId)
      : null;
    if (wantedI2i && (wantedI2i.loadImageCount || 0) >= 1 && isQwen(wantedI2i)) {
      return wantedI2i.id;
    }
    const qwen21Single = available.find((w) => (w.loadImageCount || 0) === 1 && isQwen21(w));
    if (qwen21Single) return qwen21Single.id;
    const qwen21Any = available.find((w) => (w.loadImageCount || 0) >= 1 && isQwen21(w));
    if (qwen21Any) return qwen21Any.id;
    const qwenSingle = available.find((w) => (w.loadImageCount || 0) === 1 && isQwen(w));
    if (qwenSingle) return qwenSingle.id;
    const qwenAny = available.find((w) => (w.loadImageCount || 0) >= 1 && isQwen(w));
    if (qwenAny) return qwenAny.id;
    return undefined;
  }

  const wantedT2i = comfyConfig?.defaultWorkflowId
    ? available.find((w) => w.id === comfyConfig.defaultWorkflowId)
    : null;
  if (wantedT2i && (wantedT2i.loadImageCount || 0) === 0 && isQwen(wantedT2i)) {
    return wantedT2i.id;
  }
  const qwen21T2i = available.find((w) => (w.loadImageCount || 0) === 0 && isQwen21(w));
  if (qwen21T2i) return qwen21T2i.id;
  const qwenT2i = available.find((w) => (w.loadImageCount || 0) === 0 && isQwen(w));
  if (qwenT2i) return qwenT2i.id;
  return undefined;
}
