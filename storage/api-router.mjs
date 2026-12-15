import {
  testLlmConnection,
  generateWithLlm,
  runProjectChatWithLlm,
  loadMediaAsDataUrl,
  isLlmVisionCompatible,
  testComfyConnection,
  generatePanelImageWithComfy,
} from './ai-connectors.mjs';

export function createApiRouter(storage) {
  return async function handleApiRequest(method, urlPath, body = {}) {
    const cleanMethod = String(method || 'GET').toUpperCase();
    const cleanPath = String(urlPath || '/').split('?')[0];

    try {
      // Projects
      if (cleanMethod === 'GET' && cleanPath === '/api/projects') {
        return { status: 200, data: { projects: storage.listProjects() } };
      }
      if (cleanMethod === 'POST' && cleanPath === '/api/projects') {
        return { status: 201, data: storage.createProject(body) };
      }

      let match = cleanPath.match(/^\/api\/projects\/([^/]+)$/);
      if (match) {
        const projectId = decodeURIComponent(match[1]);
        if (cleanMethod === 'GET') {
          const workspace = storage.getProjectWorkspace(projectId);
          if (!workspace) return { status: 404, data: { error: 'Projet introuvable.' } };
          return { status: 200, data: workspace };
        }
        if (cleanMethod === 'PATCH') {
          return { status: 200, data: storage.updateProject(projectId, body) };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.deleteProject(projectId) };
        }
      }

      // Chapters
      match = cleanPath.match(/^\/api\/projects\/([^/]+)\/chapters$/);
      if (match && cleanMethod === 'POST') {
        const projectId = decodeURIComponent(match[1]);
        return { status: 201, data: { chapter: storage.createChapter(projectId, body) } };
      }

      match = cleanPath.match(/^\/api\/chapters\/([^/]+)$/);
      if (match) {
        const chapterId = decodeURIComponent(match[1]);
        if (cleanMethod === 'PATCH') {
          return { status: 200, data: { chapter: storage.updateChapter(chapterId, body) } };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.deleteChapter(chapterId) };
        }
      }

      // Pages
      match = cleanPath.match(/^\/api\/chapters\/([^/]+)\/pages$/);
      if (match && cleanMethod === 'POST') {
        const chapterId = decodeURIComponent(match[1]);
        return { status: 201, data: { page: storage.createPage(chapterId, body) } };
      }

      match = cleanPath.match(/^\/api\/pages\/([^/]+)$/);
      if (match) {
        const pageId = decodeURIComponent(match[1]);
        if (cleanMethod === 'PATCH') {
          return { status: 200, data: { page: storage.updatePage(pageId, body) } };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.deletePage(pageId) };
        }
      }

      match = cleanPath.match(/^\/api\/pages\/([^/]+)\/template$/);
      if (match && cleanMethod === 'POST') {
        const pageId = decodeURIComponent(match[1]);
        const panels = storage.applyTemplateToPage(pageId, body.templateId, {
          preserveScripts: body.preserveScripts !== false,
        });
        return { status: 200, data: { panels } };
      }

      match = cleanPath.match(/^\/api\/pages\/([^/]+)\/restore-snapshot$/);
      if (match && cleanMethod === 'POST') {
        const pageId = decodeURIComponent(match[1]);
        return { status: 200, data: storage.restorePageSnapshot(pageId, body) };
      }

      // Panels
      match = cleanPath.match(/^\/api\/pages\/([^/]+)\/panels$/);
      if (match && cleanMethod === 'POST') {
        const pageId = decodeURIComponent(match[1]);
        return { status: 201, data: { panel: storage.createPanel(pageId, body) } };
      }

      match = cleanPath.match(/^\/api\/pages\/([^/]+)\/panels\/batch$/);
      if (match && cleanMethod === 'PATCH') {
        return { status: 200, data: { panels: storage.batchUpdatePanels(body.updates || []) } };
      }

      match = cleanPath.match(/^\/api\/panels\/([^/]+)\/split$/);
      if (match && cleanMethod === 'POST') {
        const panelId = decodeURIComponent(match[1]);
        return { status: 201, data: { panel: storage.splitPanel(panelId, body.mode || 'vertical') } };
      }

      match = cleanPath.match(/^\/api\/panels\/([^/]+)$/);
      if (match) {
        const panelId = decodeURIComponent(match[1]);
        if (cleanMethod === 'PATCH') {
          return { status: 200, data: { panel: storage.updatePanel(panelId, body) } };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.deletePanel(panelId) };
        }
      }

      // Chat Co-Creation history
      match = cleanPath.match(/^\/api\/projects\/([^/]+)\/chat$/);
      if (match) {
        const projectId = decodeURIComponent(match[1]);
        if (cleanMethod === 'POST') {
          return { status: 201, data: { message: storage.addChatMessage(projectId, body) } };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.clearChatMessages(projectId) };
        }
      }

      // Bubbles
      match = cleanPath.match(/^\/api\/pages\/([^/]+)\/bubbles$/);
      if (match && cleanMethod === 'POST') {
        const pageId = decodeURIComponent(match[1]);
        return { status: 201, data: { bubble: storage.createBubble(pageId, body) } };
      }

      match = cleanPath.match(/^\/api\/bubbles\/([^/]+)$/);
      if (match) {
        const bubbleId = decodeURIComponent(match[1]);
        if (cleanMethod === 'PATCH') {
          return { status: 200, data: { bubble: storage.updateBubble(bubbleId, body) } };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.deleteBubble(bubbleId) };
        }
      }

      // Media assets
      match = cleanPath.match(/^\/api\/projects\/([^/]+)\/media$/);
      if (match && cleanMethod === 'POST') {
        const projectId = decodeURIComponent(match[1]);
        const rawBase64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
        const buffer = Buffer.from(rawBase64, 'base64');
        const asset = storage.saveMediaAsset({
          projectId,
          pageNumber: body.pageNumber ?? 0,
          category: body.category || 'panel',
          title: body.title || '',
          prompt: body.prompt || '',
          width: body.width || 0,
          height: body.height || 0,
          buffer,
          mimeType: body.mimeType || 'image/png',
          fileName: body.fileName || 'upload.png',
        });
        return { status: 201, data: { asset } };
      }

      match = cleanPath.match(/^\/api\/media\/([^/]+)$/);
      if (match && cleanMethod === 'DELETE') {
        const assetId = decodeURIComponent(match[1]);
        return { status: 200, data: storage.deleteMediaAsset(assetId) };
      }

      // Settings
      if (cleanMethod === 'GET' && cleanPath === '/api/settings') {
        return { status: 200, data: { settings: storage.getSettings() } };
      }
      if (cleanMethod === 'PUT' && cleanPath === '/api/settings') {
        return { status: 200, data: { settings: storage.saveSettings(body) } };
      }

      // ComfyUI workflows (shared library backed by the workflows/ folder)
      if (cleanMethod === 'GET' && cleanPath === '/api/workflows') {
        return { status: 200, data: { workflows: storage.listWorkflows() } };
      }
      match = cleanPath.match(/^\/api\/workflows\/([^/]+)$/);
      if (match) {
        const workflowId = decodeURIComponent(match[1]);
        if (cleanMethod === 'GET') {
          const workflow = storage.getWorkflow(workflowId);
          if (!workflow) return { status: 404, data: { error: 'Workflow introuvable.' } };
          return { status: 200, data: { workflow } };
        }
        if (cleanMethod === 'PUT') {
          return { status: 200, data: { workflow: storage.saveWorkflow(workflowId, body) } };
        }
        if (cleanMethod === 'DELETE') {
          return { status: 200, data: storage.deleteWorkflow(workflowId) };
        }
      }

      // AI connectors
      if (cleanMethod === 'POST' && cleanPath === '/api/ai/llm/test') {
        const settings = storage.getSettings();
        const result = await testLlmConnection({ ...settings.llm, ...(body || {}) });
        return { status: 200, data: result };
      }
      if (cleanMethod === 'POST' && cleanPath === '/api/ai/llm/generate') {
        const settings = storage.getSettings();
        const referenceMedia = body?.referenceMediaId
          ? storage.getMediaAsset(body.referenceMediaId)
          : null;
        const refData =
          referenceMedia && isLlmVisionCompatible(settings.llm)
            ? await loadMediaAsDataUrl(storage, referenceMedia.id).catch(() => null)
            : null;
        const result = await generateWithLlm(settings.llm, {
          ...body,
          referenceMedia,
          referenceMediaDataUrl: refData?.dataUrl || null,
        });
        return { status: 200, data: result };
      }
      if (cleanMethod === 'POST' && cleanPath === '/api/ai/llm/chat') {
        const settings = storage.getSettings();
        const projectId = String(body?.projectId || '').trim();
        if (!projectId) {
          return { status: 400, data: { error: 'projectId requis.' } };
        }
        let savedUserMessage = null;
        if (!body?.resumeState) {
          const text = String(body?.message || '').trim();
          if (!text) {
            return { status: 400, data: { error: 'Message requis.' } };
          }
          savedUserMessage = storage.addChatMessage(projectId, {
            role: 'user',
            text,
            panelId: body?.selectedPanelId || null,
            contextMediaId: body?.contextMediaId || null,
          });
        }
        const result = await runProjectChatWithLlm(storage, settings, {
          ...body,
          skipMessageId: savedUserMessage?.id || null,
        });
        if (result.status === 'needs_page_renders') {
          return { status: 200, data: result };
        }
        const assistantMessage = storage.addChatMessage(projectId, {
          role: 'assistant',
          text: result.reply,
          panelId: result.targetPanelId || body?.selectedPanelId || null,
          variations: result.variations || [],
          contextMediaId: body?.contextMediaId || null,
        });
        return {
          status: 200,
          data: {
            status: 'done',
            message: assistantMessage,
            variations: result.variations || [],
            toolEvents: result.toolEvents || [],
            visionUsed: Boolean(result.visionUsed),
          },
        };
      }
      if (cleanMethod === 'POST' && cleanPath === '/api/ai/comfy/test') {
        const settings = storage.getSettings();
        const result = await testComfyConnection({ ...settings.comfyui, ...(body || {}) });
        return { status: 200, data: result };
      }
      if (cleanMethod === 'POST' && cleanPath === '/api/ai/comfy/generate') {
        const settings = storage.getSettings();
        const result = await generatePanelImageWithComfy(storage, settings.comfyui, body);
        return { status: 200, data: result };
      }

      return { status: 404, data: { error: `Route inconnue : ${cleanMethod} ${cleanPath}` } };
    } catch (err) {
      return { status: 400, data: { error: err.message || 'Erreur serveur' } };
    }
  };
}
