(function (root) {
  'use strict';

  function splitDataUrl(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!match) return null;
    return { mimeType: match[1], base64: match[2] };
  }

  async function parseJsonSafe(res) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }

  async function queryRagFormulate({ notegptUrl, query, sessionContext = '', homebrewItems = null, cohereApiKey = '', topK = 6, signal }) {
    const base = (notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
    let res;
    try {
      res = await fetch(`${base}/rag/formulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          query,
          sessionContext,
          homebrewItems,
          cohereApiKey,
          topK
        })
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw new Error('Cancelled by user.');
      }
      throw new Error(`Local RAG bridge unreachable at ${base}. Run "python -B notegpt_bridge.py".`);
    }

    const body = await parseJsonSafe(res);
    if (!res.ok || !body?.ok) {
      throw new Error(body?.error || `RAG error (${res.status})`);
    }
    return body;
  }

  async function generateText({ settings, prompt, sceneImageDataUrl, signal, ragQuery, sessionContext, homebrewItems, jobId, referenceImages = [] }) {
    const provider = settings?.provider || 'openai';
    const apiKey = (settings?.apiKey || '').trim();

    if (provider === 'rag') {
      const res = await queryRagFormulate({
        notegptUrl: settings?.notegptUrl,
        query: ragQuery || prompt,
        sessionContext: sessionContext || prompt,
        homebrewItems,
        cohereApiKey: apiKey,
        topK: 6,
        signal
      });
      return res.answer;
    }

    if (provider === 'codex-cli') {
      const base = (settings?.notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
      const refs = Array.isArray(referenceImages) ? referenceImages.filter(Boolean).slice(0, 1) : [];
      let res;
      try {
        res = await fetch(`${base}/codex/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            jobId,
            prompt,
            systemPrompt: 'You are an evocative, deeply human tabletop RPG chronicler. Ground your story strictly in the session record, D&D 5e PHB rules, and Homebrew items provided.',
            model: (settings?.textModel || 'gpt-6.2-astra').trim(),
            baseUrl: (settings?.customBaseUrl || 'https://agentrouter.org/v1').trim(),
            apiKey,
            referenceImages: refs
          })
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new Error('Cancelled by user.');
        }
        throw new Error(`Local Codex CLI bridge unreachable at ${base}. Run "python -B notegpt_bridge.py".`);
      }
      const body = await parseJsonSafe(res);
      if (!res.ok || !body?.ok || !body?.text) {
        throw new Error(body?.error || `Codex CLI error (${res.status})`);
      }
      return body.text;
    }

    if (provider === 'agy-cli') {
      const base = (settings?.notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
      let res;
      try {
        res = await fetch(`${base}/agy/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            jobId,
            prompt,
            systemPrompt: 'You are an evocative, deeply human tabletop RPG chronicler. Ground your story strictly in the Key Moments, session record, D&D 5e PHB rules, and Homebrew items provided.',
            model: (settings?.textModel || '').trim(),
            openCmd: false
          })
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new Error('Cancelled by user.');
        }
        throw new Error(`Local Agy CLI bridge unreachable at ${base}. Run "python -B notegpt_bridge.py".`);
      }
      const body = await parseJsonSafe(res);
      if (!res.ok || !body?.ok || !body?.text) {
        throw new Error(body?.error || `Agy CLI error (${res.status})`);
      }
      return body.text;
    }

    if (provider === 'claude-cli') {
      const base = (settings?.notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
      let res;
      try {
        res = await fetch(`${base}/claude/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            jobId,
            prompt,
            systemPrompt: 'You are an evocative, deeply human tabletop RPG chronicler. Ground your story strictly in the session record, D&D 5e PHB rules, and Homebrew items provided.',
            model: (settings?.textModel || '').trim(),
            baseUrl: (settings?.customBaseUrl || '').trim(),
            apiKey
          })
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new Error('Cancelled by user.');
        }
        throw new Error(`Local Claude Code bridge unreachable at ${base}. Run "python -B notegpt_bridge.py".`);
      }
      const body = await parseJsonSafe(res);
      if (!res.ok || !body?.ok || !body?.text) {
        throw new Error(body?.error || `Claude Code CLI error (${res.status})`);
      }
      return body.text;
    }

    if (!apiKey) {
      throw new Error('Missing API key in Settings.');
    }

    if (provider === 'gemini') {
      const model = (settings.textModel || 'gemini-3.8-flash').trim().replace(/^models\//, '');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const parts = [{ text: prompt }];
      const img = splitDataUrl(sceneImageDataUrl);
      if (img) {
        parts.push({
          inline_data: {
            mime_type: img.mimeType,
            data: img.base64
          }
        });
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: {
            temperature: 0.85
          }
        })
      });

      const body = await parseJsonSafe(res);
      if (!res.ok) {
        throw new Error(body?.error?.message || `Gemini API error (${res.status})`);
      }

      const text = body?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('')
        .trim();
      if (!text) {
        throw new Error('Gemini returned an empty response.');
      }
      return text;
    }

    // OpenAI or Custom OpenAI-compatible
    const baseUrl = (
      provider === 'custom'
        ? (settings.customBaseUrl || 'https://api.openai.com/v1')
        : 'https://api.openai.com/v1'
    ).replace(/\/+$/, '');

    const model = (settings.textModel || 'gpt-4o-mini').trim();
    const messages = [
      {
        role: 'system',
        content: 'You are an evocative, deeply human tabletop RPG chronicler. Write grounded, emotionally resonant stories based strictly on the session record.'
      }
    ];

    if (sceneImageDataUrl && provider === 'openai') {
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: sceneImageDataUrl, detail: 'low' } }
        ]
      });
    } else {
      messages.push({ role: 'user', content: prompt });
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal,
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.85
      })
    });

    const body = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(body?.error?.message || `Chat API error (${res.status})`);
    }

    const text = body?.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new Error('Chat API returned an empty response.');
    }
    return text;
  }

  async function checkNotegptBridge(notegptUrl) {
    const base = (notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
    try {
      const res = await fetch(`${base}/health`, { method: 'GET' });
      const body = await parseJsonSafe(res);
      if (!res.ok || !body?.ok) {
        return { ok: false, error: body?.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        scriptExists: Boolean(body.scriptExists),
        scriptPath: body.scriptPath || ''
      };
    } catch (err) {
      return {
        ok: false,
        error: err?.message || 'Bridge offline'
      };
    }
  }

  async function getNotegptStatus(notegptUrl, jobId) {
    const base = (notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
    try {
      const qs = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
      const res = await fetch(`${base}/status${qs}`, { method: 'GET' });
      if (!res.ok) return null;
      return await parseJsonSafe(res);
    } catch {
      return null;
    }
  }

  async function cancelNotegptJob(notegptUrl, jobId) {
    const base = (notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
    try {
      const res = await fetch(`${base}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: jobId || null })
      });
      return await parseJsonSafe(res);
    } catch {
      return { ok: false };
    }
  }

  async function generateImage({ settings, prompt, referenceImages = [], jobId, signal }) {
    const imageProvider = settings?.imageProvider === 'notegpt' ? 'notegpt' : (settings?.provider || 'openai');

    if (imageProvider === 'notegpt') {
      const base = (settings?.notegptUrl || 'http://127.0.0.1:38421').replace(/\/+$/, '');
      const refs = settings?.notegptUseSceneRef && Array.isArray(referenceImages)
        ? referenceImages.filter(Boolean)
        : [];

      let res;
      try {
        res = await fetch(`${base}/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            jobId,
            prompt,
            mode: settings?.notegptPromptMode || 'file',
            aspectRatio: settings?.notegptAspectRatio || '16:9',
            model: settings?.notegptModel || 'gpt2',
            prefix: settings?.notegptPrefix || '',
            suffix: settings?.notegptSuffix || '',
            enhance: Boolean(settings?.notegptEnhance),
            referenceImages: refs
          })
        });
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) {
          throw new Error('Cancelled by user.');
        }
        throw new Error(`NoteGPT bridge is unreachable at ${base}. Run "python -B notegpt_bridge.py" first.`);
      }

      const body = await parseJsonSafe(res);
      if (!res.ok || !body?.ok || !body?.imageDataUrl) {
        throw new Error(body?.error || `NoteGPT bridge error (${res.status})`);
      }
      return body.imageDataUrl;
    }

    const provider = imageProvider;
    const apiKey = (settings?.apiKey || '').trim();
    const imageModel = (settings?.imageModel || '').trim();

    if (!apiKey) {
      throw new Error('Missing API key in Settings.');
    }
    if (!imageModel) {
      return null;
    }

    if (provider === 'gemini') {
      const cleanImageModel = imageModel.replace(/^models\//, '');
      if (cleanImageModel.startsWith('imagen-')) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanImageModel)}:predict?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({
            instances: [{ prompt }],
            parameters: { sampleCount: 1, aspectRatio: '16:9' }
          })
        });
        const body = await parseJsonSafe(res);
        if (!res.ok) {
          throw new Error(body?.error?.message || `Imagen API error (${res.status})`);
        }
        const b64 = body?.predictions?.[0]?.bytesBase64Encoded;
        if (!b64) {
          throw new Error('Imagen returned no image bytes.');
        }
        return `data:image/png;base64,${b64}`;
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanImageModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ['TEXT', 'IMAGE']
          }
        })
      });
      const body = await parseJsonSafe(res);
      if (!res.ok) {
        throw new Error(body?.error?.message || `Gemini image error (${res.status})`);
      }
      const parts = body?.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        const inline = part.inlineData || part.inline_data;
        if (inline?.data) {
          const mime = inline.mimeType || inline.mime_type || 'image/png';
          return `data:${mime};base64,${inline.data}`;
        }
      }
      throw new Error('Gemini image model returned no image data.');
    }

    // OpenAI or OpenAI-compatible
    const baseUrl = (
      provider === 'custom'
        ? (settings.customBaseUrl || 'https://api.openai.com/v1')
        : 'https://api.openai.com/v1'
    ).replace(/\/+$/, '');

    const payload = {
      model: imageModel,
      prompt,
      n: 1,
      size: '1024x1024'
    };
    if (imageModel.startsWith('dall-e')) {
      payload.response_format = 'b64_json';
    }

    const res = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal,
      body: JSON.stringify(payload)
    });

    const body = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(body?.error?.message || `Image API error (${res.status})`);
    }

    const item = body?.data?.[0];
    if (item?.b64_json) {
      return `data:image/png;base64,${item.b64_json}`;
    }
    if (item?.url) {
      return item.url;
    }
    throw new Error('Image API returned no image output.');
  }

  const api = {
    generateText,
    generateImage,
    queryRagFormulate,
    checkNotegptBridge,
    getNotegptStatus,
    cancelNotegptJob
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FoundryLoreLLM = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
