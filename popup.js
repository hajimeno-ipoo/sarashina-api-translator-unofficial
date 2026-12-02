// popup.js - Sarashina 翻訳 ポップアップ制御（言語方向対応版）

document.addEventListener("DOMContentLoaded", async () => {
  const pageTranslateDirEl = document.getElementById("page-translate-dir");
  const translatePageBtn = document.getElementById("translate-page-btn");
  const sourceTextEl = document.getElementById("source-text");
  const textTranslateDirEl = document.getElementById("text-translate-dir");
  const translateBtn = document.getElementById("translate-btn");
  const explainBtn = document.getElementById("explain-btn");
  const resultTitle = document.getElementById("result-title");
  const resultProgressLabel = document.getElementById("result-progress-label");
  const followUpForm = document.getElementById("follow-up-form");
  const followUpInput = document.getElementById("follow-up-input");
  const followUpSubmit = document.getElementById("follow-up-submit");
  const followUpStatus = document.getElementById("follow-up-status");
  const followUpError = document.getElementById("follow-up-error");
  let textBusy = false;
  let translation = null;
  let explanation = null;
  const resultGroupEl = document.getElementById("result-group");
  const resultTextEl = document.getElementById("result-text");
  const resultProgress = document.getElementById("result-progress");
  const resultContent = document.getElementById("result-content");
  const copyBtn = document.getElementById("copy-btn");
  const errorBoxEl = document.getElementById("error-box");
  const pageErrorBox = document.getElementById("page-error-box");
  const settingsErrorBox = document.getElementById("settings-error-box");
  const apiKeyWarningEl = document.getElementById("api-key-warning");
  const openSettingsIcon = document.getElementById("open-settings-icon");
  const openSettingsLink = document.getElementById("open-settings-link");

  // 設定画面を開く
  function openOptions(event) {
    event.preventDefault();
    if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    } else {
      window.open(chrome.runtime.getURL("options.html"));
    }
  }

  openSettingsIcon.addEventListener("click", openOptions);
  openSettingsLink.addEventListener("click", openOptions);

  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  function selectTab(selectedTab) {
    for (const tab of tabs) {
      const active = tab === selectedTab;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
    }
  }
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", event => {
      let next;
      switch (event.key) {
        case "ArrowLeft": next = tabs[(index - 1 + tabs.length) % tabs.length]; break;
        case "ArrowRight": next = tabs[(index + 1) % tabs.length]; break;
        case "Home": next = tabs[0]; break;
        case "End": next = tabs[tabs.length - 1]; break;
        default: return;
      }
      event.preventDefault();
      selectTab(next);
      next.focus();
    });
  }

  // 1. ページ全体翻訳ボタン
  const showReadingsBtn = document.getElementById("show-readings-btn");
  const removeReadingsBtn = document.getElementById("remove-readings-btn");
  async function requestPageReadings(remove) {
    clearError(pageErrorBox);
    showReadingsBtn.disabled = removeReadingsBtn.disabled = true;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!Number.isInteger(tab?.id) || tab.id < 0 || !/^https?:\/\//.test(tab.url || "")) {
        throw new Error("通常のWebサイト（https://〜）でお試しください。");
      }
      const response = await chrome.runtime.sendMessage({
        action: remove ? "remove_page_readings" : "launch_page_readings", tabId: tab.id
      });
      if (!response?.success) throw new Error(response?.error || "読み付けを起動できませんでした。");
      window.close();
    } catch (error) {
      showError(error.message, pageErrorBox);
    } finally {
      showReadingsBtn.disabled = removeReadingsBtn.disabled = false;
    }
  }
  showReadingsBtn.addEventListener("click", () => { void requestPageReadings(false); });
  removeReadingsBtn.addEventListener("click", () => { void requestPageReadings(true); });

  translatePageBtn.addEventListener("click", async () => {
    clearError(pageErrorBox);
    translatePageBtn.disabled = true;
    translatePageBtn.textContent = "起動中...";

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.id) {
        throw new Error("アクティブなタブを取得できませんでした。");
      }

      const url = tab.url || "";
      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        throw new Error("Chrome内部ページや設定画面（chrome://等）では拡張機能の実行が制限されています。通常のWebサイト（https://〜）でお試しください。");
      }

      const direction = pageTranslateDirEl ? pageTranslateDirEl.value : "en_to_ja";

      // background 経由で確実にスクリプトを注入・起動
      const response = await chrome.runtime.sendMessage({
        action: "launch_page_translation",
        tabId: tab.id,
        direction: direction
      });

      if (response && response.success) {
        window.close();
      } else {
        throw new Error(response?.error || "ページ全体翻訳の起動に失敗しました。");
      }
    } catch (err) {
      showError(err.message || "予期しないエラーが発生しました。", pageErrorBox);
      translatePageBtn.disabled = false;
      translatePageBtn.textContent = "ページ全体を翻訳";
    }
  });

  // 2. テキストの翻訳・解説と追加質問
  function setTextBusy(busy) {
    textBusy = busy;
    translateBtn.disabled = explainBtn.disabled = busy;
    sourceTextEl.readOnly = followUpInput.readOnly = busy;
    textTranslateDirEl.disabled = busy;
    followUpSubmit.disabled = busy || !followUpInput.value.trim();
  }

  function showExplanation() {
    resultTitle.textContent = "解説";
    resultTextEl.textContent = [explanation.explanationText, ...explanation.history.map(message =>
      `${message.role === "user" ? "質問" : "回答"}：\n${message.content}`
    )].join("\n\n");
    resultGroupEl.hidden = resultContent.hidden = false;
    followUpForm.hidden = false;
  }

  async function performTextTask(action) {
    if (textBusy) return;
    const text = sourceTextEl.value.trim();
    if (!text) {
      showError("翻訳・解説するテキストを入力してください。");
      return;
    }
    if (text.length > 5000) {
      showError("原文の上限文字数（5,000文字）を超えています。");
      return;
    }
    clearError();
    clearError(followUpError);
    if (action === "explain" && explanation?.sourceText === text) {
      showExplanation();
      return;
    }
    if (action === "translate") {
      translation = explanation = null;
    }
    followUpInput.value = "";
    followUpForm.hidden = true;
    resultGroupEl.hidden = false;
    resultProgress.hidden = false;
    resultContent.hidden = true;
    resultProgressLabel.textContent = action === "explain" ? "解説を作成中" : "翻訳中";
    setTextBusy(true);
    const unmountLoading = globalThis.SarashinaFeedback?.mountLoading(
      document.getElementById("result-orb"), { size: 32 }
    );
    try {
      const translatedText = translation?.sourceText === text ? translation.translatedText : undefined;
      const response = await chrome.runtime.sendMessage({
        action, text,
        ...(action === "translate" ? { direction: textTranslateDirEl.value }
          : translatedText ? { translatedText } : {})
      });
      const answer = action === "explain" ? response?.data?.explanationText : response?.data?.translatedText;
      if (!response?.success || typeof answer !== "string" || !answer.trim()) {
        throw new Error(response?.error || "結果を取得できませんでした。もう一度お試しください。");
      }
      if (action === "explain") {
        explanation = { sourceText: text, translatedText, explanationText: answer, history: [] };
        showExplanation();
      } else {
        translation = { sourceText: text, translatedText: answer };
        resultTitle.textContent = "訳文";
        resultTextEl.textContent = answer;
        resultContent.hidden = false;
      }
    } catch (error) {
      showError(error.message || "予期しないエラーが発生しました。");
    } finally {
      unmountLoading?.();
      resultProgress.hidden = true;
      resultGroupEl.hidden = resultContent.hidden;
      setTextBusy(false);
    }
  }

  translateBtn.addEventListener("click", () => { void performTextTask("translate"); });
  explainBtn.addEventListener("click", () => { void performTextTask("explain"); });
  sourceTextEl.addEventListener("input", () => {
    translation = explanation = null;
    followUpInput.value = "";
    followUpForm.hidden = resultGroupEl.hidden = true;
    clearError();
    clearError(followUpError);
  });
  sourceTextEl.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void performTextTask("translate");
    }
  });
  followUpInput.addEventListener("input", () => {
    followUpSubmit.disabled = textBusy || !followUpInput.value.trim();
  });
  followUpForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (textBusy || !explanation) return;
    const question = followUpInput.value.trim();
    if (!question) return;
    clearError(followUpError);
    setTextBusy(true);
    followUpStatus.hidden = false;
    try {
      const response = await chrome.runtime.sendMessage({
        action: "ask_explanation", text: explanation.sourceText,
        ...(explanation.translatedText ? { translatedText: explanation.translatedText } : {}),
        explanationText: explanation.explanationText, history: explanation.history, question
      });
      if (!response?.success || typeof response.data?.answerText !== "string" || !response.data.answerText.trim()) {
        throw new Error(response?.error || "回答を取得できませんでした。もう一度送信してください。");
      }
      explanation.history.push({ role: "user", content: question }, { role: "assistant", content: response.data.answerText });
      followUpInput.value = "";
      showExplanation();
      resultTextEl.scrollTop = resultTextEl.scrollHeight;
    } catch (error) {
      showError(error.message || "追加質問の送信に失敗しました。", followUpError);
    } finally {
      followUpStatus.hidden = true;
      setTextBusy(false);
    }
  });

  const chatPanel = document.getElementById("chat-panel");
  const chatForm = document.getElementById("chat-form");
  const chatInput = document.getElementById("chat-input");
  const chatSubmit = document.getElementById("chat-submit");
  const chatReset = document.getElementById("chat-reset");
  const chatMessages = document.getElementById("chat-messages");
  const chatStatus = document.getElementById("chat-status");
  const chatError = document.getElementById("chat-error");
  let chatHistory = [];
  let chatBusy = false;

  function updateChatControls() {
    chatInput.readOnly = chatBusy;
    chatSubmit.disabled = chatBusy || !chatInput.value.trim();
    chatReset.disabled = chatBusy || (!chatHistory.length && !chatInput.value);
    chatStatus.hidden = !chatBusy;
  }

  function renderChat(pendingMessage) {
    chatMessages.replaceChildren();
    const messages = pendingMessage ? [...chatHistory, { role: "user", content: pendingMessage }] : chatHistory;
    if (!messages.length) {
      const empty = document.createElement("p");
      empty.className = "chat-empty";
      empty.textContent = "質問や相談を入力してください。";
      chatMessages.append(empty);
    }
    for (const message of messages) {
      const turn = document.createElement("div");
      turn.className = "chat-turn";
      turn.dataset.role = message.role;
      const speaker = document.createElement("div");
      speaker.className = "chat-speaker";
      speaker.textContent = message.role === "user" ? "あなた" : "Sarashina";
      const text = document.createElement("div");
      text.className = "chat-text";
      text.textContent = message.content;
      turn.append(speaker, text);
      chatMessages.append(turn);
    }
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  chatInput.addEventListener("input", updateChatControls);
  chatReset.addEventListener("click", () => {
    if (chatBusy) return;
    chatHistory = [];
    chatInput.value = "";
    clearError(chatError);
    renderChat();
    updateChatControls();
    chatInput.focus();
  });
  chatForm.addEventListener("submit", async event => {
    event.preventDefault();
    const message = chatInput.value.trim();
    if (chatBusy || !message) return;
    clearError(chatError);
    chatBusy = true;
    updateChatControls();
    renderChat(message);
    const unmountLoading = globalThis.SarashinaFeedback?.mountLoading(
      document.getElementById("chat-orb"), { size: 32 }
    );
    try {
      const response = await chrome.runtime.sendMessage({ action: "chat", message, history: chatHistory });
      if (!response?.success || typeof response.data?.replyText !== "string" || !response.data.replyText.trim()) {
        throw new Error(response?.error || "回答を取得できませんでした。もう一度送信してください。");
      }
      chatHistory.push({ role: "user", content: message }, { role: "assistant", content: response.data.replyText });
      chatInput.value = "";
    } catch (error) {
      showError(error.message || "メッセージの送信に失敗しました。", chatError);
    } finally {
      unmountLoading?.();
      chatBusy = false;
      renderChat();
      updateChatControls();
      if (!chatPanel.hidden) chatInput.focus({ preventScroll: true });
    }
  });
  chatInput.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      chatForm.requestSubmit();
    }
  });

  // コピー機能
  copyBtn.addEventListener("click", async () => {
    const text = resultTextEl.textContent;
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = "コピー済み";
      copyBtn.classList.add("copied");
      setTimeout(() => {
        copyBtn.textContent = "コピー";
        copyBtn.classList.remove("copied");
      }, 1500);
    } catch (e) {
      console.error("クリップボードコピー失敗:", e);
    }
  });

  function showError(message, box = errorBoxEl) {
    box.textContent = message;
    box.hidden = false;
  }

  function clearError(box = errorBoxEl) {
    box.textContent = "";
    box.hidden = true;
  }

  try {
    const response = await chrome.runtime.sendMessage({ action: "prepare_api_key_storage" });
    if (!response?.success) throw new Error(response?.error);

    const [{ pageDefaultDirection }, { apiKey }] = await Promise.all([
      chrome.storage.sync.get("pageDefaultDirection"),
      chrome.storage.local.get("apiKey")
    ]);
    apiKeyWarningEl.hidden = Boolean(apiKey?.trim());
    if (pageDefaultDirection) pageTranslateDirEl.value = pageDefaultDirection;
  } catch {
    showError("設定を読み込めませんでした。ポップアップを開き直してください。", settingsErrorBox);
  }
});
