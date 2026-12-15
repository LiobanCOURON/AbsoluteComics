import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createStorage } from './db.mjs';
import { createApiRouter } from './api-router.mjs';
import {
  buildChatTools,
  generateWithLlm,
  isLlmVisionCompatible,
  loadMediaAsDataUrl,
  runProjectChatWithLlm,
  sanitizePageSnapshots,
} from './ai-connectors.mjs';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64'
);

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = {};
      if (rawBody) {
        try {
          jsonBody = JSON.parse(rawBody);
        } catch {
          jsonBody = {};
        }
      }
      await handler(req, res, jsonBody);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function createTempStorage() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-ai-test-'));
  const workflowsDir = path.join(rootDir, 'workflows');
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.writeFileSync(
    path.join(workflowsDir, 'test-gen.json'),
    JSON.stringify({
      name: 'Test Workflow',
      workflow: {
        1: { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
        2: { class_type: 'CLIPTextEncode', inputs: { text: '%negative%' } },
        3: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
        4: { class_type: 'KSampler', inputs: { seed: 1, positive: ['1', 0], negative: ['2', 0], latent_image: ['3', 0] } },
        5: { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: 'test' } },
      },
    })
  );
  const storage = createStorage({
    rootDir,
    dataDir: path.join(rootDir, 'data'),
    imagesDir: path.join(rootDir, 'images'),
    seedDir: path.join(process.cwd(), 'seed-assets'),
    workflowsDir,
  });
  return {
    rootDir,
    storage,
    cleanup: () => {
      storage.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

test('isLlmVisionCompatible detects multimodal models and respects manual overrides', () => {
  assert.equal(isLlmVisionCompatible({ model: 'qwen2.5-vl:7b', vision: 'auto' }), true);
  assert.equal(isLlmVisionCompatible({ model: 'qwen3.5:9b', vision: 'auto' }), true);
  assert.equal(isLlmVisionCompatible({ model: 'llava:13b', vision: 'auto' }), true);
  assert.equal(isLlmVisionCompatible({ model: 'gemma3:12b', vision: 'auto' }), true);
  assert.equal(isLlmVisionCompatible({ model: 'gpt-4o-mini', vision: 'auto' }), true);

  assert.equal(isLlmVisionCompatible({ model: 'llama3.1:8b', vision: 'auto' }), false);
  assert.equal(isLlmVisionCompatible({ model: 'mistral:7b', vision: 'auto' }), false);
  assert.equal(isLlmVisionCompatible({ model: 'qwen2.5-coder:7b', vision: 'auto' }), false);
  assert.equal(isLlmVisionCompatible({ model: 'gemma3:1b', vision: 'auto' }), false);

  assert.equal(isLlmVisionCompatible({ model: 'llama3.1:8b', vision: 'enabled' }), true);
  assert.equal(isLlmVisionCompatible({ model: 'qwen2.5-vl:7b', vision: 'disabled' }), false);
});

test('buildChatTools exposes view_page, set_panel_prompt, and Qwen Image 2.1 prompting guidance', () => {
  const tools = buildChatTools();
  const names = tools.map((t) => t.function.name);
  assert.deepEqual(names, ['view_page', 'set_panel_prompt', 'generate_panel_image']);

  const genTool = tools.find((t) => t.function.name === 'generate_panel_image');
  assert.match(genTool.function.description, /Qwen Image 2\.1/i);
  assert.match(genTool.function.description, /anglais naturel/i);
  assert.match(genTool.function.description, /no speech bubbles/i);
});

test('sanitizePageSnapshots validates data URLs and page keys', () => {
  const clean = sanitizePageSnapshots({
    '1': 'data:image/jpeg;base64,/9j/4AAQ',
    '2': 'data:image/png;base64,iVBORw==',
    '0': 'data:image/png;base64,iVBORw==',
    abc: 'data:image/png;base64,iVBORw==',
    '3': 'javascript:alert(1)',
    '4': 'data:image/svg+xml;base64,PHN2Zz4=',
  });
  assert.deepEqual(Object.keys(clean), ['1', '2']);
});

test('loadMediaAsDataUrl loads saved media and blocks traversal outside allowed directories', async () => {
  const { storage, cleanup } = createTempStorage();
  try {
    const project = storage.listProjects()[0];
    const asset = storage.saveMediaAsset({
      projectId: project.id,
      pageNumber: 1,
      category: 'panel',
      title: 'Ref',
      buffer: PNG_1X1,
      mimeType: 'image/png',
      fileName: 'ref.png',
    });
    const loaded = await loadMediaAsDataUrl(storage, asset.id);
    assert.ok(loaded);
    assert.match(loaded.dataUrl, /^data:image\/png;base64,/);

    const fakeStorage = {
      ...storage,
      getMediaAsset: () => asset,
      getMediaAssetPath: () => '/etc/passwd',
    };
    await assert.rejects(() => loadMediaAsDataUrl(fakeStorage, asset.id), /non autorisé/i);
  } finally {
    cleanup();
  }
});

test('generateWithLlm sends image_url when vision-compatible and falls back on 400 rejection', async () => {
  const capturedBodies = [];
  let rejectVisionOnce = true;

  const mockLlm = await startMockServer((req, res, body) => {
    if (req.url === '/v1/chat/completions') {
      capturedBodies.push(body);
      const hasImage = body.messages.some((m) => Array.isArray(m.content));
      if (rejectVisionOnce && hasImage) {
        rejectVisionOnce = false;
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model does not support image input' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Clean comic panel in rain' } }],
        })
      );
      return;
    }
    res.writeHead(404).end();
  });

  try {
    const out1 = await generateWithLlm(
      { endpoint: `${mockLlm.url}/v1`, model: 'qwen2.5-vl:7b', vision: 'auto' },
      {
        mode: 'image_prompt',
        format: 'bd',
        scriptText: 'Scene sous la pluie',
        referenceMediaDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      }
    );
    assert.equal(out1.text, 'Clean comic panel in rain');
    assert.equal(capturedBodies.length, 2);
    assert.equal(Array.isArray(capturedBodies[0].messages[1].content), true);
    assert.equal(typeof capturedBodies[1].messages[1].content, 'string');

    capturedBodies.length = 0;
    await generateWithLlm(
      { endpoint: `${mockLlm.url}/v1`, model: 'llama3.1:8b', vision: 'auto' },
      {
        mode: 'image_prompt',
        format: 'bd',
        scriptText: 'Scene sans vision',
        referenceMediaDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      }
    );
    assert.equal(capturedBodies.length, 1);
    assert.equal(typeof capturedBodies[0].messages[1].content, 'string');
  } finally {
    await mockLlm.close();
  }
});

test('runProjectChatWithLlm handles view_page client-render continuation and generate_panel_image', async () => {
  const { storage, cleanup } = createTempStorage();
  const router = createApiRouter(storage);
  const project = storage.listProjects()[0];
  const ws = storage.getProjectWorkspace(project.id);
  const chapter = ws.chapters[0];
  storage.createPage(chapter.id, { title: 'Planche 2', templateId: '2x2' });

  const llmRequests = [];
  let llmPhase = 'request_view_page2';

  const mockLlm = await startMockServer((req, res, body) => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    llmRequests.push(body);
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (llmPhase === 'request_view_page2') {
      llmPhase = 'after_view_page2';
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_view_2',
                    type: 'function',
                    function: { name: 'view_page', arguments: JSON.stringify({ pageNumber: 2 }) },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }

    if (llmPhase === 'after_view_page2') {
      llmPhase = 'request_generate';
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'La planche 2 est bien composée avec 4 cases vides.',
              },
            },
          ],
        })
      );
      return;
    }

    if (llmPhase === 'request_generate') {
      llmPhase = 'after_generate';
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_gen_1',
                    type: 'function',
                    function: {
                      name: 'generate_panel_image',
                      arguments: JSON.stringify({
                        pageNumber: 1,
                        panelNumber: 1,
                        prompt:
                          'Clean Franco-Belgian ligne claire comic illustration, wide shot of a misty harbor at dawn, fishing boats along stone quays, no speech bubbles, no text',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }

    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'J’ai généré l’illustration de la case 1 sur la planche 1.',
            },
          },
        ],
      })
    );
  });

  const mockComfy = await startMockServer((req, res) => {
    if (req.url === '/prompt' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: 'job_123' }));
      return;
    }
    if (req.url === '/history/job_123') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          job_123: {
            outputs: {
              5: { images: [{ filename: 'panel_out.png', subfolder: '', type: 'output' }] },
            },
          },
        })
      );
      return;
    }
    if (req.url.startsWith('/view')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG_1X1);
      return;
    }
    res.writeHead(404).end();
  });

  try {
    storage.saveSettings({
      llm: { endpoint: `${mockLlm.url}/v1`, model: 'qwen3.5:9b', vision: 'auto' },
      comfyui: { endpoint: mockComfy.url, defaultWorkflowId: 'test-gen' },
    });

    const initialUserMsgCount = ws.chatMessages.filter((m) => m.role === 'user').length;

    // 1. User asks to view page 2 through API router -> needs_page_renders
    const step1 = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      message: 'Regarde la planche 2 stp',
      activePageNumber: 1,
      pageSnapshots: { '1': 'data:image/jpeg;base64,/9j/4AAQ' },
    });
    assert.equal(step1.status, 200);
    assert.equal(step1.data.status, 'needs_page_renders');
    assert.deepEqual(step1.data.requestedPages, [2]);

    // 2. Client renders page 2 and resumes
    const step2 = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      activePageNumber: 1,
      pageSnapshots: {
        '1': 'data:image/jpeg;base64,/9j/4AAQ',
        '2': 'data:image/jpeg;base64,/9j/PAGE2SNAP',
      },
      resumeState: step1.data.resumeState,
    });
    assert.equal(step2.status, 200);
    assert.equal(step2.data.status, 'done');
    assert.equal(step2.data.visionUsed, true);
    assert.match(step2.data.message.text, /planche 2/i);

    // Check that the second LLM request carried tool output as JSON string + user message with image_url
    const secondMessages = llmRequests[1].messages;
    const toolMsg = secondMessages.find((m) => m.role === 'tool');
    assert.equal(typeof toolMsg.content, 'string');
    assert.equal(JSON.parse(toolMsg.content).visualAttached, true);
    const visualFollowUp = secondMessages[secondMessages.length - 1];
    assert.equal(visualFollowUp.role, 'user');
    assert.equal(
      visualFollowUp.content.some(
        (p) => p.type === 'image_url' && p.image_url?.url === 'data:image/jpeg;base64,/9j/PAGE2SNAP'
      ),
      true
    );

    // 3. User asks to generate panel 1 -> LLM calls generate_panel_image -> variation saved
    const step3 = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      message: 'Génère un port brumeux à l’aube pour la case 1',
      activePageNumber: 1,
      selectedPanelId: ws.panels[0].id,
      pageSnapshots: { '1': 'data:image/jpeg;base64,/9j/4AAQ' },
    });
    assert.equal(step3.status, 200);
    assert.equal(step3.data.status, 'done');
    assert.equal(step3.data.variations.length, 1);
    assert.equal(step3.data.message.variations.length, 1);

    // Check workspace persistence: user message wasn't duplicated during resume
    const updatedWs = storage.getProjectWorkspace(project.id);
    const userMsgs = updatedWs.chatMessages.filter((m) => m.role === 'user');
    assert.equal(userMsgs.length, initialUserMsgCount + 2);
    const updatedPanel1 = updatedWs.panels.find((p) => p.id === ws.panels[0].id);
    assert.equal(updatedPanel1.mediaId, step3.data.variations[0].mediaId);
    assert.match(updatedPanel1.imagePrompt, /misty harbor/i);
  } finally {
    await mockLlm.close();
    await mockComfy.close();
    cleanup();
  }
});

test('preferImg2Img routes right-click image edit to a LoadImage I2I workflow and uploads reference', async () => {
  const { rootDir, storage, cleanup } = createTempStorage();
  const router = createApiRouter(storage);
  // Add an I2I workflow with LoadImage alongside the default text-to-image workflow
  fs.writeFileSync(
    path.join(rootDir, 'workflows', 'qwen-i2i-edit.json'),
    JSON.stringify({
      name: 'Qwen Edit I2I',
      workflow: {
        1: { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
        2: { class_type: 'CLIPTextEncode', inputs: { text: '%negative%' } },
        3: { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
        4: { class_type: 'VAEEncode', inputs: { pixels: ['3', 0] } },
        5: { class_type: 'KSampler', inputs: { seed: 1, positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0] } },
        6: { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'i2i_out' } },
      },
    })
  );

  const project = storage.listProjects()[0];
  const ws = storage.getProjectWorkspace(project.id);
  const srcAsset = storage.saveMediaAsset({
    projectId: project.id,
    pageNumber: 1,
    category: 'panel',
    title: 'Source Panel',
    buffer: PNG_1X1,
    mimeType: 'image/png',
    fileName: 'src.png',
  });

  let uploadedCount = 0;
  let queuedHasLoadImage = false;
  let llmTurn = 0;

  const mockLlm = await startMockServer((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    llmTurn += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (llmTurn === 1) {
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_i2i_1',
                    type: 'function',
                    function: {
                      name: 'generate_panel_image',
                      // Intentionally omit useContextReference to verify preferImg2Img enables it automatically
                      arguments: JSON.stringify({
                        prompt: 'Same scene at dusk with dramatic storm clouds, no speech bubbles, no text',
                      }),
                    },
                  },
                ],
              },
            },
          ],
        })
      );
      return;
    }
    res.end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Retouche I2I terminée.' } }],
      })
    );
  });

  const mockComfy = await startMockServer((req, res, body) => {
    if (req.url === '/upload/image' && req.method === 'POST') {
      uploadedCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'uploaded_src.png' }));
      return;
    }
    if (req.url === '/prompt' && req.method === 'POST') {
      queuedHasLoadImage = body?.prompt?.['3']?.inputs?.image === 'uploaded_src.png';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: 'i2i_job' }));
      return;
    }
    if (req.url === '/history/i2i_job') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          i2i_job: { outputs: { 6: { images: [{ filename: 'i2i_out.png', subfolder: '', type: 'output' }] } } },
        })
      );
      return;
    }
    if (req.url.startsWith('/view')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG_1X1);
      return;
    }
    res.writeHead(404).end();
  });

  try {
    storage.saveSettings({
      llm: { endpoint: `${mockLlm.url}/v1`, model: 'qwen3.5:9b', vision: 'auto' },
      comfyui: { endpoint: mockComfy.url, defaultWorkflowId: 'test-gen', defaultI2iWorkflowId: '' },
    });

    const res = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      message: 'Rends le ciel orageux',
      activePageNumber: 1,
      selectedPanelId: ws.panels[0].id,
      contextMediaId: srcAsset.id,
      preferImg2Img: true,
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.status, 'done');
    assert.equal(uploadedCount, 1);
    assert.equal(queuedHasLoadImage, true);
    assert.equal(res.data.variations.length, 1);
  } finally {
    await mockLlm.close();
    await mockComfy.close();
    cleanup();
  }
});

test('POST /api/pages/:id/restore-snapshot transactionally restores panels and bubbles with IDs', async () => {
  const { storage, cleanup } = createTempStorage();
  const router = createApiRouter(storage);
  try {
    const project = storage.listProjects()[0];
    const wsBefore = storage.getProjectWorkspace(project.id);
    const page = wsBefore.pages[0];
    const origPanels = wsBefore.panels.filter((p) => p.pageId === page.id);
    const origBubbles = wsBefore.bubbles.filter((b) => b.pageId === page.id);

    const snapshot = {
      page: {
        id: page.id,
        title: page.title,
        notes: page.notes,
        pageWidth: page.pageWidth,
        pageHeight: page.pageHeight,
        margin: page.margin,
        gutter: page.gutter,
      },
      panels: origPanels,
      bubbles: origBubbles,
    };

    // Mutate: delete a panel and add a bubble
    await router('DELETE', `/api/panels/${encodeURIComponent(origPanels[0].id)}`);
    await router('POST', `/api/pages/${encodeURIComponent(page.id)}/bubbles`, {
      text: 'Temp bubble',
    });

    const mutated = storage.getProjectWorkspace(project.id);
    assert.equal(mutated.panels.filter((p) => p.pageId === page.id).length, origPanels.length - 1);

    // Restore snapshot -> exact original panels and bubbles return with original IDs
    const restoreRes = await router('POST', `/api/pages/${encodeURIComponent(page.id)}/restore-snapshot`, snapshot);
    assert.equal(restoreRes.status, 200);
    const restoredWs = storage.getProjectWorkspace(project.id);
    assert.deepEqual(
      restoredWs.panels.filter((p) => p.pageId === page.id).map((p) => p.id),
      origPanels.map((p) => p.id)
    );
    assert.deepEqual(
      restoredWs.bubbles.filter((b) => b.pageId === page.id).map((b) => b.id),
      origBubbles.map((b) => b.id)
    );
  } finally {
    cleanup();
  }
});

test('/generate and /edit slash commands bypass LLM and pass prompt verbatim to Qwen 2.1 workflows', async () => {
  const { storage, rootDir, cleanup } = createTempStorage();
  const router = createApiRouter(storage);

  fs.mkdirSync(path.join(rootDir, 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(rootDir, 'workflows', 'qwen-21-turbo-gen.json'),
    JSON.stringify({
      name: 'Qwen 2.1 Turbo Gen',
      workflow: {
        1: { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
        2: { class_type: 'CLIPTextEncode', inputs: { text: '%negative%' } },
        3: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
        4: { class_type: 'KSampler', inputs: { seed: 1, positive: ['1', 0], negative: ['2', 0], latent_image: ['3', 0] } },
        5: { class_type: 'SaveImage', inputs: { images: ['4', 0], filename_prefix: 'qwen_gen' } },
      },
    })
  );
  fs.writeFileSync(
    path.join(rootDir, 'workflows', 'qwen-21-edit.json'),
    JSON.stringify({
      name: 'Qwen 2.1 Edit',
      workflow: {
        1: { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } },
        2: { class_type: 'CLIPTextEncode', inputs: { text: '%negative%' } },
        3: { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
        4: { class_type: 'VAEEncode', inputs: { pixels: ['3', 0] } },
        5: { class_type: 'KSampler', inputs: { seed: 1, positive: ['1', 0], negative: ['2', 0], latent_image: ['4', 0] } },
        6: { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'qwen_edit' } },
      },
    })
  );

  const project = storage.listProjects()[0];
  const ws = storage.getProjectWorkspace(project.id);
  const emptyPanel = storage.updatePanel(ws.panels[0].id, { mediaId: null });

  const recordedPrompts = [];
  let uploadedCount = 0;

  const mockComfy = await startMockServer((req, res, body) => {
    if (req.url === '/upload/image' && req.method === 'POST') {
      uploadedCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'panel_ref.png' }));
      return;
    }
    if (req.url === '/prompt' && req.method === 'POST') {
      const promptText = body?.prompt?.['1']?.inputs?.text;
      const loadImage = body?.prompt?.['3']?.inputs?.image || null;
      recordedPrompts.push({ promptText, loadImage });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `job_${recordedPrompts.length}` }));
      return;
    }
    if (req.url.startsWith('/history/job_')) {
      const jobId = req.url.split('/').pop();
      const outNode = jobId === 'job_1' ? '5' : '6';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          [jobId]: { outputs: { [outNode]: { images: [{ filename: `${jobId}.png`, subfolder: '', type: 'output' }] } } },
        })
      );
      return;
    }
    if (req.url.startsWith('/view')) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(PNG_1X1);
      return;
    }
    res.writeHead(404).end();
  });

  try {
    // Deliberately leave LLM endpoint empty to prove /generate and /edit work without an LLM!
    storage.saveSettings({
      llm: { endpoint: '', model: '', vision: 'auto' },
      comfyui: { endpoint: mockComfy.url, defaultWorkflowId: '', defaultI2iWorkflowId: '' },
    });

    // /edit on a panel without any image gives a clear error
    const noRefEdit = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      message: '/edit Turn sky purple',
      activePageNumber: 1,
      selectedPanelId: emptyPanel.id,
    });
    assert.equal(noRefEdit.status, 400);

    // /generate passes verbatim text to Qwen 2.1 T2I
    const genRes = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      message: '/generate Wide shot of a wooden lighthouse in mist, clean line art',
      activePageNumber: 1,
      selectedPanelId: emptyPanel.id,
    });
    assert.equal(genRes.status, 200);
    assert.equal(genRes.data.status, 'done');
    assert.equal(genRes.data.variations.length, 1);
    assert.equal(genRes.data.toolEvents[0].tool, 'direct_qwen_command');
    assert.equal(genRes.data.toolEvents[0].command, 'generate');
    assert.equal(genRes.data.toolEvents[0].workflowId, 'qwen-21-turbo-gen');
    assert.equal(recordedPrompts[0].promptText, 'Wide shot of a wooden lighthouse in mist, clean line art');
    assert.equal(recordedPrompts[0].loadImage, null);

    // /edit on the now-illustrated panel passes verbatim text + uploaded reference to Qwen 2.1 Edit
    const editRes = await router('POST', '/api/ai/llm/chat', {
      projectId: project.id,
      message: '/edit Add warm orange lantern light on the cliff',
      activePageNumber: 1,
      selectedPanelId: emptyPanel.id,
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.variations.length, 1);
    assert.equal(editRes.data.toolEvents[0].command, 'edit');
    assert.equal(editRes.data.toolEvents[0].workflowId, 'qwen-21-edit');
    assert.equal(uploadedCount, 1);
    assert.equal(recordedPrompts[1].promptText, 'Add warm orange lantern light on the cliff');
    assert.equal(recordedPrompts[1].loadImage, 'panel_ref.png');
  } finally {
    await mockComfy.close();
    cleanup();
  }
});

