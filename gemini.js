const GEMINI_WORKER_URL = "https://gemini-financas.otavioleuck2.workers.dev";

let aiAttachedFiles = []; // [{ mimeType, data, label, kind }]
let aiMediaRecorder = null;
let aiAudioChunks = [];
let aiExtractedItems = [];
let aiChatMessages = [];

let aiRhFiles = []; // [{ mimeType, data, label }]
let aiRhPlan = null; // { resumoExplicacao, observacoesImportantes, acoes: [...] }

// ===== UTILITÁRIOS DE COMUNICAÇÃO E MÍDIA =====
function cleanJsonText(raw) {
  let txt = String(raw || "").trim();
  if (txt.startsWith("```")) {
    txt = txt.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  return txt;
}

async function callGeminiWorker(contents, systemInstruction = null, isJson = false) {
  const modelsToTry = ["gemini-2.5-flash", "gemini-flash-latest"];
  let lastError = null;

  for (let i = 0; i < modelsToTry.length; i++) {
    const modelName = modelsToTry[i];
    const payload = { model: modelName, contents };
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

    if (res.ok) {
      const json = await res.json();
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) throw new Error("A IA não retornou resposta.");
      return isJson ? cleanJsonText(text) : text;
    }

    const errText = await res.text();
    lastError = new Error(`Erro (${res.status}): ${errText}`);
    if (res.status !== 404) break;
  }

  throw lastError || new Error("Falha ao comunicar com a IA.");
}

// Comprime imagens grandes do celular mantendo o texto nítido para leitura OCR do Gemini
function fileToMediaObject(file) {
  return new Promise((resolve, reject) => {
    const isImage = file.type && file.type.startsWith("image/");
    if (!isImage) {
      const reader = new FileReader();
      reader.onload = ev => {
        const b64 = String(ev.target.result || "").split(",")[1];
        resolve({
          mimeType: file.type || "application/pdf",
          data: b64,
          label: file.name,
          kind: "file"
        });
      };
      reader.onerror = () => reject(new Error("Erro ao ler arquivo " + file.name));
      reader.readAsDataURL(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 1600;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w >= h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.84);
          resolve({
            mimeType: "image/jpeg",
            data: dataUrl.split(",")[1],
            label: file.name,
            kind: "image"
          });
        } catch (e) {
          resolve({
            mimeType: file.type,
            data: String(ev.target.result || "").split(",")[1],
            label: file.name,
            kind: "image"
          });
        }
      };
      img.onerror = () => {
        resolve({
          mimeType: file.type,
          data: String(ev.target.result || "").split(",")[1],
          label: file.name,
          kind: "image"
        });
      };
      img.src = ev.target.result;
    };
    reader.onerror = () => reject(new Error("Erro ao ler imagem " + file.name));
    reader.readAsDataURL(file);
  });
}

// ===== NAVEGAÇÃO DO MODAL IA =====
function openAiModal(tab = 'lancamento') {
  switchAiTab(tab);
  if ($('aiChatMonthRef')) $('aiChatMonthRef').innerText = `${state.currentMonth}/${state.currentYear}`;
  openModal('aiModal');
}

function switchAiTab(tab) {
  if (tab === 'faxina') {
    switchAiTab('auditoria');
    runAiRecategorize();
    return;
  }
  const map = {
    lancamento: { tab: 'tabAiLancamento', body: 'aiBodyLancamento' },
    rh: { tab: 'tabAiRh', body: 'aiBodyRh' },
    consultor: { tab: 'tabAiConsultor', body: 'aiBodyConsultor' },
    auditoria: { tab: 'tabAiAuditoria', body: 'aiBodyAuditoria' }
  };
  Object.keys(map).forEach(k => {
    const tEl = $(map[k].tab);
    const bEl = $(map[k].body);
    if (tEl) tEl.classList.toggle('active', k === tab);
    if (bEl) bEl.style.display = (k === tab) ? 'flex' : 'none';
  });
}

// ===== ABA 1: ANEXOS MÚLTIPLOS + ÁUDIO + EXTRAÇÃO DE LANÇAMENTOS =====
async function handleAiFileSelect(e) {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;
  for (const f of files) {
    try {
      const media = await fileToMediaObject(f);
      aiAttachedFiles.push(media);
    } catch (err) {
      showCustomAlert("Arquivo", err.message, "⚠️");
    }
  }
  renderAiAttachmentList();
  e.target.value = '';
}

function renderAiAttachmentList() {
  const wrap = $('aiAttachmentList');
  const clearBtn = $('btnAiClearFiles');
  if (!wrap) return;
  wrap.innerHTML = '';
  aiAttachedFiles.forEach((f, idx) => {
    const icon = f.kind === 'audio' ? '🎙️' : (f.mimeType === 'application/pdf' ? '📄' : '🖼️');
    wrap.innerHTML += `<span class="ai-file-chip">${icon} ${esc(f.label)} <button type="button" onclick="removeAiAttachment(${idx})">✕</button></span>`;
  });
  if (clearBtn) clearBtn.style.display = aiAttachedFiles.length > 0 ? 'inline-flex' : 'none';
}

function removeAiAttachment(idx) {
  aiAttachedFiles.splice(idx, 1);
  renderAiAttachmentList();
}

function clearAiAttachments() {
  aiAttachedFiles = [];
  renderAiAttachmentList();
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
        aiAttachedFiles.push({
          mimeType: blob.type,
          data: String(ev.target.result || "").split(',')[1],
          label: 'Áudio gravado',
          kind: 'audio'
        });
        renderAiAttachmentList();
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

async function runAiExtract() {
  const promptText = $('aiPromptInput').value.trim();
  if (!promptText && aiAttachedFiles.length === 0) {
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

Analise o texto, imagens, PDFs ou áudios enviados pelo usuário e extraia TODAS as transações financeiras (despesas ou receitas).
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
    aiAttachedFiles.forEach(media => {
      parts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.data
        }
      });
    });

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
  clearAiAttachments();
  closeModal('aiModal');
  renderYears();
  renderTabs();
  fillSelects();
  render();
  syncToCloud();
  showToast(`✨ ${count} lançamento(s) salvo(s) pela IA!`);
}

// ===== ABA 2: RH, FÉRIAS & HOLERITE (MÚLTIPLOS ARQUIVOS + ALTERAÇÃO MULTI-MÊS) =====
async function handleAiRhFilesSelect(e) {
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;
  for (const f of files) {
    try {
      const media = await fileToMediaObject(f);
      aiRhFiles.push(media);
    } catch (err) {
      showCustomAlert("Arquivo RH", err.message, "⚠️");
    }
  }
  renderAiRhFilesList();
  e.target.value = '';
}

function renderAiRhFilesList() {
  const wrap = $('aiRhFilesList');
  const clearBtn = $('btnAiRhClear');
  if (!wrap) return;
  wrap.innerHTML = '';
  aiRhFiles.forEach((f, idx) => {
    const icon = f.mimeType === 'application/pdf' ? '📄' : '🖼️';
    wrap.innerHTML += `<span class="ai-file-chip">${icon} ${esc(f.label)} <button type="button" onclick="removeAiRhFile(${idx})">✕</button></span>`;
  });
  if (clearBtn) clearBtn.style.display = aiRhFiles.length > 0 ? 'inline-flex' : 'none';
}

function removeAiRhFile(idx) {
  aiRhFiles.splice(idx, 1);
  renderAiRhFilesList();
}

function clearAiRhFiles() {
  aiRhFiles = [];
  renderAiRhFilesList();
}

function buildRhWindowContext() {
  const baseYear = parseInt(state.currentYear, 10) || new Date().getFullYear();
  let baseMonthIdx = MONTHS.indexOf(state.currentMonth);
  if (baseMonthIdx === -1) baseMonthIdx = new Date().getMonth();

  // Envia 1 mês anterior + mês atual + 3 meses seguintes (cobrindo virada de ano!)
  const windowMonths = [];
  for (let offset = -1; offset <= 3; offset++) {
    const total = baseMonthIdx + offset;
    const y = baseYear + Math.floor(total / 12);
    const mIdx = ((total % 12) + 12) % 12;
    const yStr = String(y);
    const mName = MONTHS[mIdx];
    const existing = state.years[yStr] && state.years[yStr][mName] ? state.years[yStr][mName] : { incomes: [], expenses: [] };
    windowMonths.push({
      ano: yStr,
      mes: mName,
      datasCiclos: getCycleDates(y, mIdx),
      receitasExistentes: (existing.incomes || []).map((inc, idx) => ({
        indice: idx,
        nome: inc.name,
        valor: Number(inc.value) || 0,
        data: inc.date || ""
      })),
      despesasExistentes: (existing.expenses || []).map(exp => ({
        id: exp.id,
        descricao: exp.descricao,
        categoria: exp.categoria,
        formaPgto: exp.formaPgto,
        valor: Number(exp.valor) || 0,
        vencimento: exp.vencimento || "",
        status: exp.status || ""
      }))
    });
  }

  return {
    hoje: new Date().toISOString().split('T')[0],
    perfil: getUserName(activeUser),
    mesVisualizado: `${MONTHS[baseMonthIdx]}/${baseYear}`,
    mesesDisponiveis: MONTHS,
    janelaMeses: windowMonths
  };
}

async function runAiRhAnalysis() {
  const noteText = $('aiRhNoteInput').value.trim();
  if (aiRhFiles.length === 0 && !noteText) {
    showCustomAlert("Faltam arquivos", "Anexe pelo menos um papel de RH (foto ou PDF de Aviso/Recibo de Férias ou Holerite) ou escreva os detalhes no campo de texto.", "📄");
    return;
  }

  const btn = $('btnAiRhAnalyze');
  btn.disabled = true;
  btn.innerText = "⏳ Lendo documentos de RH e calculando impacto nos meses...";
  $('aiRhResultWrap').style.display = 'none';

  try {
    const rhContext = buildRhWindowContext();

    const sysPrompt = `Você é um especialista em RH trabalhista brasileiro (CLT) e planejador financeiro pessoal que explica tudo em linguagem SUPER SIMPLES para quem não entende de RH.

O usuário anexou documentos de RH (como Aviso de Férias, Recibo de Férias, Holerite/Contracheque, recibo de 13º, etc.) e/ou escreveu observações.
Abaixo estão os meses já cadastrados no sistema financeiro dele (com o "indice" exato de cada receita e "id" de cada despesa):
${JSON.stringify(rhContext)}

SUA MISSÃO:
1. Leia TODOS os arquivos anexados com máxima atenção (datas de início/fim de férias, dias de descanso, abono pecuniário/venda de dias, valor bruto, 1/3 constitucional, adiantamento de 13º se houver, descontos de INSS/IRRF, valor LÍQUIDO a receber e data de pagamento).
2. Entenda a mecânica CLT brasileira do que acontece no mês das férias e nos meses seguintes:
   - O valor líquido das férias entra ANTES de sair de férias (até 2 dias antes do início).
   - No mês de pagamento do salário referente ao período em que o funcionário ficou de férias (lembrando: no Brasil, o salário que cai no 5º dia útil de um mês geralmente paga os dias trabalhados do mês ANTERIOR), o salário vem PROPORCIONAL apenas aos dias trabalhados (ou R$ 0 se tirou 30 dias no mês anterior), pois os dias de férias já foram pagos adiantados no recibo!
   - Se o período de férias cruzar a virada do mês (ex: 20/12 a 03/01), explique e calcule o impacto nos DOIS pagamentos de salário afetados (ex: salário de Janeiro referente a Dezembro, e salário de Fevereiro referente a Janeiro).
   - Verifique também impacto em Adiantamento (vale do dia 20) e benefícios como Flash/VR se existirem nas receitas do usuário.
   - Compare o que está nos documentos com o que já está cadastrado em "receitasExistentes" nos meses da janela!
     * Se já existe uma receita de "Salário", "Adiantamento", "Férias" ou "Flash" naquele mês que precisa mudar de valor ou nome, use "update_income" passando o "alvoIndice" exato!
     * Se uma receita cadastrada NÃO vai cair (ex: adiantamento zerado por 30 dias de férias), use "delete_income" com o "alvoIndice" exato (ou update_income para o valor proporcional se for parcial).
     * Se uma entrada nova precisa ser criada (ex: "Férias (Líquido)" na data de pagamento, ou salário proporcional num mês futuro que ainda está vazio), use "add_income".
     * Só crie/altere despesas se houver algum desconto avulso fora do holerite que precise entrar como saída.

RETORNE EXCLUSIVAMENTE UM JSON VÁLIDO no formato exato abaixo:
{
  "resumoExplicacao": "Texto claro, organizado por mês, explicando em português simples: quanto entra de férias, quando cai, por que o salário/adiantamento da volta vem diferente e exatamente quanto deve cair em cada pagamento.",
  "observacoesImportantes": [
    "Lista de premissas, estimativas ou itens para o usuário confirmar com o RH (ex: 'O valor do salário na volta é uma estimativa proporcional baseada no salário base; pode variar levemente por causa da faixa de INSS/IRRF')."
  ],
  "acoes": [
    {
      "acao": "add_income" | "update_income" | "delete_income" | "add_expense" | "update_expense" | "delete_expense",
      "ano": "2026",
      "mes": "Dezembro",
      "motivo": "Explicação em 1 frase do porquê dessa alteração",
      "alvoIndice": 0,
      "alvoId": "",
      "alvoNomeAtual": "Salário",
      "valorAnterior": 1413.00,
      "novoNome": "Salário (Proporcional - 15 dias trab.)",
      "novoValor": 706.50,
      "novaData": "2027-01-07",
      "categoria": "OUTROS",
      "formaPgto": "DINHEIRO",
      "status": "À PAGAR"
    }
  ]
}

REGRAS OBRIGATÓRIAS DO JSON:
- "mes" DEVE ser exatamente um destes nomes: ${JSON.stringify(MONTHS)}.
- "ano" DEVE ser string com 4 dígitos (ex: "2026" ou "2027").
- "novaData" DEVE estar no formato "YYYY-MM-DD" (use as datas de "datasCiclos" do mês quando precisar estimar o dia de pagamento de Salário/Adiantamento/Flash).
- "novoValor" e "valorAnterior" DEVEM ser números (float com ponto, ex: 1250.50).
- Para "update_income" e "delete_income", informe o "alvoIndice" EXATO que veio em "receitasExistentes" daquele ano/mês. Nunca invente um alvoIndice que não existe! Se aquele mês estiver sem receitas cadastradas, use "add_income".
- Se não houver nenhuma alteração necessária, retorne "acoes": [].`;

    const parts = [];
    parts.push({
      text: noteText
        ? `Observação do usuário: ${noteText}
Analise os documentos anexados e monte o plano completo de alterações.`
        : "Analise todos os documentos de RH anexados, explique o que vai acontecer com minhas férias e salários seguintes e monte o plano de alterações no sistema."
    });
    aiRhFiles.forEach(media => {
      parts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.data
        }
      });
    });

    const rawResponse = await callGeminiWorker([{ role: "user", parts }], sysPrompt, true);
    const parsed = JSON.parse(rawResponse);

    aiRhPlan = {
      resumoExplicacao: parsed.resumoExplicacao || "Análise concluída.",
      observacoesImportantes: Array.isArray(parsed.observacoesImportantes) ? parsed.observacoesImportantes : [],
      acoes: Array.isArray(parsed.acoes) ? parsed.acoes.map(a => ({ ...a, _checked: true })) : []
    };

    renderAiRhResult();
  } catch (err) {
    showCustomAlert("Erro na análise de RH", err.message, "❌");
  } finally {
    btn.disabled = false;
    btn.innerText = "🏖️ Analisar Papéis de RH e Montar Plano";
  }
}

function renderAiRhResult() {
  if (!aiRhPlan) return;
  $('aiRhResultWrap').style.display = 'flex';
  $('aiRhExplainText').innerText = aiRhPlan.resumoExplicacao;

  const notesBox = $('aiRhNotesBox');
  const notesList = $('aiRhNotesList');
  if (aiRhPlan.observacoesImportantes.length > 0) {
    notesBox.style.display = 'block';
    notesList.innerHTML = aiRhPlan.observacoesImportantes.map(n => `<li>${esc(n)}</li>`).join('');
  } else {
    notesBox.style.display = 'none';
  }

  const listWrap = $('aiRhActionsList');
  const applyBtn = $('btnAiRhApply');
  listWrap.innerHTML = '';

  if (aiRhPlan.acoes.length === 0) {
    listWrap.innerHTML = `<div class="ai-msg-bot" style="max-width:100%;">Nenhuma alteração automática sugerida para os meses analisados.</div>`;
    applyBtn.style.display = 'none';
    return;
  }

  applyBtn.style.display = 'inline-flex';
  aiRhPlan.acoes.forEach((a, idx) => {
    const isDelete = a.acao === 'delete_income' || a.acao === 'delete_expense';
    const isUpdate = a.acao === 'update_income' || a.acao === 'update_expense';
    const isExpense = a.acao.endsWith('_expense');
    const entityLabel = isExpense ? 'DESPESA' : 'RECEITA';

    let badgeClass = 'ai-rh-badge-add';
    let badgeText = `+ ADICIONAR ${entityLabel}`;
    if (isUpdate) {
      badgeClass = 'ai-rh-badge-update';
      badgeText = `✏️ ALTERAR ${entityLabel}`;
    } else if (isDelete) {
      badgeClass = 'ai-rh-badge-delete';
      badgeText = `🗑️ REMOVER ${entityLabel}`;
    }

    let dateFmt = a.novaData || '-';
    if (a.novaData && a.novaData.includes('-')) {
      const p = a.novaData.split('-');
      dateFmt = `${p[2]}/${p[1]}/${p[0]}`;
    }

    const oldValHtml = (isUpdate && typeof a.valorAnterior === 'number')
      ? `<span style="text-decoration: line-through; color: var(--text-muted); font-size: 0.78rem; margin-right: 6px;">${fmt(a.valorAnterior)}</span>➡️ `
      : '';

    const valEditorHtml = isDelete
      ? `<strong style="color: var(--accent-red);">${fmt(a.valorAnterior || a.novoValor || 0)}</strong>`
      : `${oldValHtml}<input type="number" step="0.01" class="ai-rh-val-input" value="${Number(a.novoValor || 0).toFixed(2)}" onchange="updateAiRhActionValue(${idx}, this.value)">`;

    const titleText = isDelete
      ? (a.alvoNomeAtual || a.novoNome || 'Item')
      : (a.novoNome || a.alvoNomeAtual || 'Item');

    listWrap.innerHTML += `
      <div class="ai-rh-action-card ${a._checked ? '' : 'unchecked'}" id="rhActionCard_${idx}">
        <input type="checkbox" ${a._checked ? 'checked' : ''} style="margin-top: 3px; width: 16px; height: 16px; cursor: pointer;" onchange="toggleAiRhAction(${idx}, this.checked)">
        <div style="flex: 1; min-width: 0;">
          <div style="display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; margin-bottom: 3px;">
            <span class="ai-rh-badge ${badgeClass}">${badgeText}</span>
            <span style="font-size: 0.74rem; font-weight: 700; color: var(--accent-blue);">📅 ${esc(a.mes)}/${esc(a.ano)}</span>
            ${!isDelete ? `<span style="font-size: 0.72rem; color: var(--text-muted);">(${dateFmt})</span>` : ''}
          </div>
          <div style="font-weight: 700; font-size: 0.86rem; margin-bottom: 2px;">${esc(titleText)}</div>
          <div style="font-size: 0.76rem; color: var(--text-muted); line-height: 1.35;">${esc(a.motivo || '')}</div>
        </div>
        <div style="display: flex; align-items: center; flex-shrink: 0;">
          ${valEditorHtml}
        </div>
      </div>`;
  });
}

function toggleAiRhAction(idx, checked) {
  if (!aiRhPlan || !aiRhPlan.acoes[idx]) return;
  aiRhPlan.acoes[idx]._checked = checked;
  const card = $('rhActionCard_' + idx);
  if (card) card.classList.toggle('unchecked', !checked);
}

function updateAiRhActionValue(idx, valStr) {
  if (!aiRhPlan || !aiRhPlan.acoes[idx]) return;
  const num = parseFloat(String(valStr).replace(',', '.'));
  if (!isNaN(num) && num >= 0) {
    aiRhPlan.acoes[idx].novoValor = num;
  }
}

function applyAiRhPlan() {
  if (!aiRhPlan || !Array.isArray(aiRhPlan.acoes)) return;
  const selected = aiRhPlan.acoes.filter(a => a._checked);
  if (selected.length === 0) {
    showCustomAlert("Nada marcado", "Marque pelo menos uma alteração para aplicar.", "⚠️");
    return;
  }

  // Backup local extra de segurança antes de alterar múltiplos meses
  try {
    localStorage.setItem('financas_backup_seguranca_' + activeUser, JSON.stringify(state));
  } catch (e) {}

  // Resolver referências exatas ANTES de qualquer exclusão/inserção para evitar deslocamento de índices
  const resolved = selected.map(a => {
    const ano = String(a.ano || state.currentYear);
    const mes = MONTHS.includes(a.mes) ? a.mes : state.currentMonth;
    if (!state.years[ano]) state.years[ano] = createEmptyYear();
    const mData = getMonthData(ano, mes);

    let incRef = null;
    if ((a.acao === 'update_income' || a.acao === 'delete_income') && typeof a.alvoIndice === 'number') {
      incRef = mData.incomes[a.alvoIndice] || null;
      // Fallback por nome se índice não bater
      if (!incRef && a.alvoNomeAtual) {
        incRef = mData.incomes.find(i => (i.name || '').toLowerCase() === a.alvoNomeAtual.toLowerCase()) || null;
      }
    }

    let expRef = null;
    if ((a.acao === 'update_expense' || a.acao === 'delete_expense') && a.alvoId) {
      const found = findExpenseGlobal(a.alvoId);
      expRef = found ? found : null;
    }

    return { a, ano, mes, mData, incRef, expRef };
  });

  let appliedCount = 0;

  resolved.forEach(({ a, ano, mes, mData, incRef, expRef }) => {
    const val = Math.round((Number(a.novoValor) || 0) * 100) / 100;
    const mIdx = MONTHS.indexOf(mes);
    const defaultDate = `${ano}-${String(mIdx + 1).padStart(2, '0')}-05`;
    const dtISO = (a.novaData && /^\d{4}-\d{2}-\d{2}$/.test(a.novaData)) ? a.novaData : defaultDate;

    if (a.acao === 'update_income') {
      if (incRef) {
        if (a.novoNome) incRef.name = a.novoNome;
        incRef.value = val;
        if (a.novaData && /^\d{4}-\d{2}-\d{2}$/.test(a.novaData)) incRef.date = a.novaData;
        appliedCount++;
      } else {
        // Se o item alvo não existia mais, cria como nova receita
        mData.incomes.push({ name: a.novoNome || a.alvoNomeAtual || 'Receita RH', value: val, date: dtISO });
        appliedCount++;
      }
    } else if (a.acao === 'delete_income') {
      if (incRef) {
        const idxNow = mData.incomes.indexOf(incRef);
        if (idxNow !== -1) {
          mData.incomes.splice(idxNow, 1);
          appliedCount++;
        }
      }
    } else if (a.acao === 'add_income') {
      mData.incomes.push({
        name: a.novoNome || 'Férias / RH',
        value: val,
        date: dtISO
      });
      appliedCount++;
    } else if (a.acao === 'add_expense') {
      addExpenseProgrammatic({
        descricao: a.novoNome || 'Desconto RH',
        valor: val,
        categoria: a.categoria || 'OUTROS',
        formaPgto: a.formaPgto || 'DINHEIRO',
        vencimento: dtISO,
        dataCompra: dtISO,
        status: a.status || 'À PAGAR',
        obs: a.motivo || 'Adicionado via IA RH'
      });
      appliedCount++;
    } else if (a.acao === 'update_expense' && expRef) {
      if (a.novoNome) expRef.exp.descricao = a.novoNome;
      expRef.exp.valor = val;
      if (a.novaData && /^\d{4}-\d{2}-\d{2}$/.test(a.novaData)) {
        const p = a.novaData.split('-');
        expRef.exp.vencimento = `${p[2]}/${p[1]}/${p[0]}`;
      }
      appliedCount++;
    } else if (a.acao === 'delete_expense' && expRef) {
      const idxNow = expRef.array.indexOf(expRef.exp);
      if (idxNow !== -1) {
        expRef.array.splice(idxNow, 1);
        appliedCount++;
      }
    }
  });

  if (appliedCount > 0) {
    aiRhPlan = null;
    $('aiRhResultWrap').style.display = 'none';
    $('aiRhNoteInput').value = '';
    clearAiRhFiles();
    closeModal('aiModal');
    renderYears();
    renderTabs();
    fillSelects();
    render();
    syncToCloud(true);
    showToast(`🏖️ ${appliedCount} alteração(ões) de RH aplicadas com sucesso!`);
  } else {
    showCustomAlert("Aviso", "Nenhuma alteração pôde ser aplicada.", "⚠️");
  }
}

// ===== ABA 3: CONSULTOR E SIMULADOR FINANCEIRO =====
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

// ===== ABA 4: AUDITORIA E FAXINA DE CATEGORIAS =====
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
