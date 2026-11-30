const GEMINI_WORKER_URL = "https://gemini-financas.otavioleuck2.workers.dev";

let aiAttachedMedia = null; // { mimeType, data (base64), label }
let aiMediaRecorder = null;
let aiAudioChunks = [];
let aiExtractedItems = [];
let aiChatMessages = [];

async function callGeminiWorker(contents, systemInstruction = null, isJson = false) {
  const payload = {
    model: "gemini-2.5-flash",
    contents
  };
  if (systemInstruction) {
    payload.systemInstruction = { parts: [{ text: systemInstruction }] };
  }
  if (isJson) {
    payload.generationConfig = { responseMimeType: "application/json" };
  }

  const res = await fetch(GEMINI_WORKER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Erro (${res.status}): ${errText}`);
  }

  const json = await res.json();
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("A IA não retornou resposta.");
  return text;
}

function openAiModal(tab = 'lancamento') {
  switchAiTab(tab);
  if ($('aiChatMonthRef')) $('aiChatMonthRef').innerText = `${state.currentMonth}/${state.currentYear}`;
  openModal('aiModal');
}

function switchAiTab(tab) {
  ['lancamento', 'consultor', 'auditoria'].forEach(t => {
    const cap = t.charAt(0).toUpperCase() + t.slice(1);
    if ($('tabAi' + cap)) $('tabAi' + cap).classList.toggle('active', t === tab);
    if ($('aiBody' + cap)) $('aiBody' + cap).style.display = (t === tab) ? 'flex' : 'none';
  });
  if (tab === 'faxina') {
    switchAiTab('auditoria');
    runAiRecategorize();
  }
}

// ===== 1. ANEXAR ARQUIVO (FOTO / PDF) E ÁUDIO =====
function handleAiFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    const base64 = ev.target.result.split(',')[1];
    aiAttachedMedia = {
      mimeType: file.type || 'application/octet-stream',
      data: base64,
      label: file.name
    };
    $('aiAttachmentBadge').innerHTML = `📎 ${esc(file.name)} <a href="#" onclick="clearAiAttachment(event)" style="color:var(--accent-red); margin-left:4px;">✕</a>`;
  };
  reader.readAsDataURL(file);
  e.target.value = '';
}

function clearAiAttachment(e) {
  if (e) e.preventDefault();
  aiAttachedMedia = null;
  $('aiAttachmentBadge').innerText = '';
}

async function toggleAiVoiceRecord() {
  const btn = $('btnAiMic');
  if (aiMediaRecorder && aiMediaRecorder.state === 'recording') {
    aiMediaRecorder.stop();
    btn.innerText = '🎙️ Falar Áudio';
    btn.classList.remove('btn-danger');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    aiAudioChunks = [];
    aiMediaRecorder = new MediaRecorder(stream);
    aiMediaRecorder.ondataavailable = e => { if (e.data.size > 0) aiAudioChunks.push(e.data); };
    aiMediaRecorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(aiAudioChunks, { type: aiMediaRecorder.mimeType || 'audio/webm' });
      const reader = new FileReader();
      reader.onload = ev => {
        aiAttachedMedia = {
          mimeType: blob.type,
          data: ev.target.result.split(',')[1],
          label: 'Áudio gravado'
        };
        $('aiAttachmentBadge').innerHTML = `🎙️ Áudio pronto <a href="#" onclick="clearAiAttachment(event)" style="color:var(--accent-red); margin-left:4px;">✕</a>`;
      };
      reader.readAsDataURL(blob);
    };
    aiMediaRecorder.start();
    btn.innerText = '⏹️ Parar Gravação';
    btn.classList.add('btn-danger');
  } catch (err) {
    showCustomAlert("Microfone", "Não foi possível acessar o microfone: " + err.message, "🎙️");
  }
}

// ===== 2. EXTRAÇÃO INTELIGENTE DE LANÇAMENTOS =====
async function runAiExtract() {
  const promptText = $('aiPromptInput').value.trim();
  if (!promptText && !aiAttachedMedia) {
    showCustomAlert("Atenção", "Digite uma descrição, grave um áudio ou anexe uma foto/PDF primeiro.", "⚠️");
    return;
  }

  const btn = $('btnAiExtrair');
  btn.disabled = true;
  btn.innerText = "⏳ Analisando com Gemini...";

  try {
    const todayISO = new Date().toISOString().split('T')[0];
    const cats = state.categories.map(c => c.name).join(', ');
    const cards = state.cards.map(c => c.name).join(', ');
    const pays = state.paymentMethods.join(', ');

    const sysPrompt = `Você é um extrator financeiro de altíssima precisão.
Hoje é ${todayISO}. O mês visualizado pelo usuário é ${state.currentMonth}/${state.currentYear}.
Categorias disponíveis: [${cats}].
Cartões cadastrados: [${cards}].
Formas de pagamento à vista: [${pays}].

Analise o texto, imagem, PDF ou áudio enviado pelo usuário e extraia TODAS as transações financeiras (despesas ou receitas).
Retorne EXCLUSIVAMENTE um JSON válido com a estrutura:
{
  "items": [
    {
      "tipo": "despesa" ou "receita",
      "descricao": "Nome curto e limpo",
      "valor": 123.45,
      "categoria": "UMA DAS CATEGORIAS DISPONÍVEIS OU SUGIRA UMA EM MAIÚSCULO",
      "formaPgto": "Nome exato de um cartão ou forma de pagamento",
      "dataCompra": "YYYY-MM-DD",
      "vencimento": "YYYY-MM-DD (se for cartão de crédito, deixe vazio '' para o sistema calcular pelo fechamento, a menos que o documento mostre o vencimento exato da fatura)",
      "status": "À PAGAR" ou "PAGO",
      "totalParcelas": 1,
      "parcelaInicial": 1,
      "obs": ""
    }
  ]
}
Regras:
- Se for compra à vista (PIX, DINHEIRO), status costuma ser "PAGO" e vencimento = dataCompra.
- Se for compra no cartão de crédito, status deve ser "À PAGAR".
- Se mencionar "em 3x", totalParcelas = 3 e parcelaInicial = 1 (o valor deve ser o valor de CADA parcela; se o texto disser "600 em 3x", valor = 200).
- Se for uma fatura completa de cartão em PDF/imagem, extraia cada compra listada nela.`;

    const parts = [];
    if (promptText) parts.push({ text: promptText });
    if (aiAttachedMedia) {
      parts.push({
        inlineData: {
          mimeType: aiAttachedMedia.mimeType,
          data: aiAttachedMedia.data
        }
      });
    }

    const rawResponse = await callGeminiWorker([{ role: "user", parts }], sysPrompt, true);
    const parsed = JSON.parse(rawResponse);
    aiExtractedItems = Array.isArray(parsed.items) ? parsed.items : [];

    if (aiExtractedItems.length === 0) {
      showCustomAlert("Nada identificado", "Não encontrei valores ou transações claras no envio.", "🤔");
      return;
    }

    renderAiExtractPreview();
  } catch (err) {
    showCustomAlert("Erro na IA", err.message, "❌");
  } finally {
    btn.disabled = false;
    btn.innerText = "✨ Processar com Gemini";
  }
}

function renderAiExtractPreview() {
  const wrap = $('aiExtractPreview');
  const list = $('aiExtractList');
  list.innerHTML = '';
  wrap.style.display = 'flex';

  aiExtractedItems.forEach((item, idx) => {
    const isInc = item.tipo === 'receita';
    const badgeColor = isInc ? 'var(--accent-green)' : 'var(--accent-red)';
    const parcInfo = (item.totalParcelas > 1) ? ` • ${item.parcelaInicial}/${item.totalParcelas}x` : '';
    list.innerHTML += `
      <div class="ai-preview-card">
        <div>
          <span style="font-size:0.7rem; font-weight:700; color:${badgeColor}; text-transform:uppercase;">${isInc ? '📥 RECEITA' : '💳 DESPESA'}</span>
          <div style="font-weight:700; margin:2px 0;">${esc(item.descricao)}</div>
          <div style="font-size:0.75rem; color:var(--text-muted);">
            ${esc(item.formaPgto || '-')} • ${esc(item.categoria || 'OUTROS')} • Compra: ${item.dataCompra || '-'}${parcInfo}
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:0.5rem;">
          <strong style="color:${badgeColor}; font-size:0.95rem;">${fmt(item.valor)}</strong>
          <button type="button" class="btn btn-danger btn-sm" onclick="removeAiExtractedItem(${idx})">✕</button>
        </div>
      </div>`;
  });
}

function removeAiExtractedItem(idx) {
  aiExtractedItems.splice(idx, 1);
  if (aiExtractedItems.length === 0) {
    $('aiExtractPreview').style.display = 'none';
  } else {
    renderAiExtractPreview();
  }
}

function confirmAiItems() {
  if (aiExtractedItems.length === 0) return;
  let count = 0;
  aiExtractedItems.forEach(item => {
    if (item.tipo === 'receita') {
      const dt = item.dataCompra || item.vencimento || `${state.currentYear}-${String(MONTHS.indexOf(state.currentMonth) + 1).padStart(2, '0')}-01`;
      const p = dt.split('-');
      const yStr = p[0] || state.currentYear;
      const mName = MONTHS[parseInt(p[1], 10) - 1] || state.currentMonth;
      const d = getMonthData(yStr, mName);
      d.incomes.push({
        name: item.descricao || 'Receita IA',
        value: parseFloat(item.valor) || 0,
        date: dt
      });
      count++;
    } else {
      addExpenseProgrammatic(item);
      count++;
    }
  });

  aiExtractedItems = [];
  $('aiExtractPreview').style.display = 'none';
  $('aiPromptInput').value = '';
  clearAiAttachment();
  closeModal('aiModal');
  renderYears();
  renderTabs();
  fillSelects();
  render();
  syncToCloud();
  showToast(`✨ ${count} lançamento(s) salvo(s) pela IA!`);
}

// ===== 3. CONSULTOR E SIMULADOR FINANCEIRO =====
function buildFinancialContext() {
  const y = state.currentYear;
  const m = state.currentMonth === 'ANNUAL' || state.currentMonth === 'INVEST' ? MONTHS[new Date().getMonth()] : state.currentMonth;
  const d = getMonthData(y, m);
  const dates = getCycleDates(parseInt(y, 10), MONTHS.indexOf(m));

  let saldoAnterior = 0;
  const targetYNum = parseInt(y, 10);
  const targetMIdx = MONTHS.indexOf(m);
  Object.keys(state.years).forEach(yStr => {
    const yNum = parseInt(yStr, 10);
    if (yNum > targetYNum) return;
    MONTHS.forEach((mName, mIdx) => {
      if (yNum === targetYNum && mIdx >= targetMIdx) return;
      const md = state.years[yStr][mName];
      if (md) {
        saldoAnterior += (md.incomes || []).reduce((s, i) => s + (Number(i.value) || 0), 0);
        saldoAnterior -= (md.expenses || []).reduce((s, e) => s + (Number(e.valor) || 0), 0);
      }
    });
  });

  const resumo = {
    perfil: getUserName(activeUser),
    mesReferencia: `${m}/${y}`,
    saldoAnterior: Number(saldoAnterior.toFixed(2)),
    regrasCiclos: dates,
    cartoes: state.cards,
    receitasDoMes: d.incomes || [],
    despesasDoMes: (d.expenses || []).map(e => ({
      descricao: e.descricao,
      categoria: e.categoria,
      formaPgto: e.formaPgto,
      valor: e.valor,
      vencimento: e.vencimento,
      status: e.status,
      parcela: e.parcela
    }))
  };
  return JSON.stringify(resumo);
}

function askAiQuick(question) {
  $('aiChatInput').value = question;
  sendAiChat();
}

async function sendAiChat() {
  const input = $('aiChatInput');
  const q = input.value.trim();
  if (!q) return;

  const box = $('aiChatHistory');
  box.innerHTML += `<div class="ai-msg-user">${esc(q)}</div>`;
  input.value = '';
  box.scrollTop = box.scrollHeight;

  const btn = $('btnAiChatSend');
  btn.disabled = true;
  const loadingId = 'ai_load_' + Date.now();
  box.innerHTML += `<div class="ai-msg-bot" id="${loadingId}">⏳ Analisando seus números...</div>`;
  box.scrollTop = box.scrollHeight;

  try {
    const contextJson = buildFinancialContext();
    const sysPrompt = `Você é um consultor financeiro pessoal direto, prático e empático integrado ao sistema Controle de Gastos.
Responda em português do Brasil, usando valores em R$ formatados, sem rodeios e com tópicos objetivos.
Dados reais do usuário neste momento:
${contextJson}`;

    aiChatMessages.push({ role: "user", parts: [{ text: q }] });
    const reply = await callGeminiWorker(aiChatMessages.slice(-8), sysPrompt, false);
    aiChatMessages.push({ role: "model", parts: [{ text: reply }] });

    const el = $(loadingId);
    if (el) el.innerText = reply;
  } catch (err) {
    const el = $(loadingId);
    if (el) el.innerText = "❌ Erro ao consultar IA: " + err.message;
  } finally {
    btn.disabled = false;
    box.scrollTop = box.scrollHeight;
  }
}

// ===== 4. AUDITORIA E FAXINA DE CATEGORIAS =====
async function runAiAudit() {
  const resBox = $('aiAuditResult');
  const btn = $('btnAiAudit');
  btn.disabled = true;
  resBox.innerHTML = '⏳ Comparando meses e buscando inconsistências...';

  try {
    const mIdx = MONTHS.indexOf(state.currentMonth);
    const prevMIdx = mIdx > 0 ? mIdx - 1 : 11;
    const prevY = mIdx > 0 ? state.currentYear : String(parseInt(state.currentYear, 10) - 1);
    const prevData = getMonthData(prevY, MONTHS[prevMIdx]);
    const curData = getMonthData();

    const payloadText = JSON.stringify({
      mesAnterior: `${MONTHS[prevMIdx]}/${prevY}`,
      despesasMesAnterior: prevData.expenses || [],
      mesAtual: `${state.currentMonth}/${state.currentYear}`,
      despesasMesAtual: curData.expenses || []
    });

    const sysPrompt = `Você é um auditor financeiro pessoal. Compare as despesas do mês anterior com o mês atual e aponte de forma curta e objetiva:
1. Contas recorrentes/fixas que apareceram no mês anterior e parecem ter sido esquecidas no mês atual.
2. Possíveis lançamentos duplicados (mesmo valor ou mesma descrição próxima).
3. Alertas de vencimentos concentrados.
Se estiver tudo certo, elogie a organização.`;

    const reply = await callGeminiWorker([{ role: "user", parts: [{ text: payloadText }] }], sysPrompt, false);
    resBox.innerHTML = `<div class="ai-msg-bot" style="max-width:100%;">${esc(reply)}</div>`;
  } catch (err) {
    resBox.innerHTML = `<span style="color:var(--accent-red);">Erro: ${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

async function runAiRecategorize() {
  const resBox = $('aiAuditResult');
  const btn = $('btnAiRecat');
  btn.disabled = true;
  resBox.innerHTML = '⏳ Analisando categorias das despesas deste mês...';

  try {
    const curData = getMonthData();
    const expenses = curData.expenses || [];
    if (expenses.length === 0) {
      resBox.innerHTML = 'Nenhuma despesa neste mês para analisar.';
      return;
    }

    const cats = state.categories.map(c => c.name).join(', ');
    const simplified = expenses.map(e => ({ id: e.id, descricao: e.descricao, categoriaAtual: e.categoria, valor: e.valor }));

    const sysPrompt = `Analise a lista de despesas e sugira uma categoria mais precisa apenas para os itens que estão mal classificados (ex: em 'BANCO' ou 'OUTROS' quando deveriam estar em 'ALIMENTAÇÃO', 'GASOLINA', 'LAZER', 'EDUCAÇÃO', 'SERVIÇOS', etc.).
Categorias existentes: [${cats}].
Retorne EXCLUSIVAMENTE um JSON válido:
{ "sugestoes": [ { "id": "id_exato", "descricao": "nome", "novaCategoria": "CATEGORIA_EM_MAIUSCULO" } ] }`;

    const raw = await callGeminiWorker([{ role: "user", parts: [{ text: JSON.stringify(simplified) }] }], sysPrompt, true);
    const parsed = JSON.parse(raw);
    const sugs = Array.isArray(parsed.sugestoes) ? parsed.sugestoes : [];

    if (sugs.length === 0) {
      resBox.innerHTML = '<div class="ai-msg-bot" style="max-width:100%;">✅ Todas as despesas deste mês já estão bem categorizadas!</div>';
      return;
    }

    window._aiRecatSuggestions = sugs;
    let html = `<div style="margin-bottom:0.5rem; font-weight:700; color:var(--accent-blue);">Encontrei ${sugs.length} sugestão(ões) de melhoria:</div>`;
    sugs.forEach(s => {
      html += `<div class="ai-preview-card" style="margin-bottom:0.4rem;"><span><strong>${esc(s.descricao)}</strong></span><span>➡️ <strong style="color:var(--accent-green);">${esc(s.novaCategoria)}</strong></span></div>`;
    });
    html += `<button type="button" class="btn btn-success btn-sm" style="margin-top:0.5rem;" onclick="applyAiRecategorize()">✅ Aplicar Todas as Categorias</button>`;
    resBox.innerHTML = html;
  } catch (err) {
    resBox.innerHTML = `<span style="color:var(--accent-red);">Erro: ${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

function applyAiRecategorize() {
  const sugs = window._aiRecatSuggestions || [];
  let applied = 0;
  sugs.forEach(s => {
    const res = findExpenseGlobal(s.id);
    if (res && res.exp && s.novaCategoria) {
      const catUp = s.novaCategoria.trim().toUpperCase();
      if (!state.categories.some(c => c.name.toUpperCase() === catUp)) {
        state.categories.push({ name: catUp, color: '#38bdf8' });
      }
      res.exp.categoria = catUp;
      applied++;
    }
  });
  if (applied > 0) {
    render();
    syncToCloud();
    showToast(`🏷️ ${applied} categoria(s) atualizada(s)!`);
    $('aiAuditResult').innerHTML = '<div class="ai-msg-bot" style="max-width:100%;">✅ Categorias aplicadas com sucesso!</div>';
  }
}
