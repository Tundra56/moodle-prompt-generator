(() => {
  "use strict";

  if (window.__moodleQuizPromptLoaded) return;
  window.__moodleQuizPromptLoaded = true;

  function findQuizContext() {
    const candidates = [window];

    try {
      if (window.opener && !window.opener.closed) {
        candidates.push(window.opener);
      }
    } catch (_) {}

    try {
      if (window.parent && window.parent !== window) {
        candidates.push(window.parent);
      }
    } catch (_) {}

    document.querySelectorAll("iframe").forEach((iframe) => {
      try {
        if (iframe.contentWindow) candidates.push(iframe.contentWindow);
      } catch (_) {}
    });

    for (const win of candidates) {
      try {
        const path = win.location.pathname || "";
        const hasQuestions = !!win.document.querySelector("div.que");
        if (/\/mod\/quiz\/(review|attempt)\.php/i.test(path) || hasQuestions) {
          return win;
        }
      } catch (_) {}
    }

    return window;
  }

  const targetWin = findQuizContext();
  const targetDoc = targetWin.document;
  const targetLoc = targetWin.location;

  const IS_REVIEW = /\/mod\/quiz\/review\.php/i.test(targetLoc.pathname || "");
  const IS_ATTEMPT = /\/mod\/quiz\/attempt\.php/i.test(targetLoc.pathname || "");

  if (!IS_REVIEW && !IS_ATTEMPT && !targetDoc.querySelector("div.que")) {
    return;
  }

  const STRIP_SELECTORS = [
    "style",
    ".accesshide",
    ".sr-only",
    ".visually-hidden",
    ".specificfeedback",
    ".generalfeedback",
    ".outcome",
    ".feedback",
    ".questioncorrectnessicon",
    ".qtype_multichoice_clearchoice",
    "img.icon",
    "i.icon",
    ".MathJax_Preview",
    ".MathJax",
    ".MathJax_Display",
    ".MJX_Assistive_MathML",
  ].join(",");

  const BLOCK_TAGS = "p,div,li,tr,h1,h2,h3,h4,h5,h6,pre,blockquote,table,ul,ol";

  function textOf(el, { singleLine = false } = {}) {
    if (!el) return "";
    const c = el.cloneNode(true);

    c.querySelectorAll('script[type^="math/tex"]').forEach((s) => {
      const display = /mode=display/.test(s.getAttribute("type") || "");
      const tex = s.textContent || "";
      s.replaceWith(display ? ` \\[${tex}\\] ` : ` \\(${tex}\\) `);
    });
    c.querySelectorAll("script").forEach((n) => n.remove());
    c.querySelectorAll(STRIP_SELECTORS).forEach((n) => n.remove());

    c.querySelectorAll("img").forEach((img) => {
      const alt = (img.getAttribute("alt") || "").trim();
      img.replaceWith(alt ? ` [immagine: ${alt}] ` : " [immagine] ");
    });
    c.querySelectorAll("br").forEach((b) => b.replaceWith("\n"));
    c.querySelectorAll(BLOCK_TAGS).forEach((b) => b.append("\n"));
    c.querySelectorAll("td,th").forEach((b) => b.append(" "));

    let t = (c.textContent || "").replace(/[ \t\u00a0\u200b]+/g, " ");
    if (singleLine) return t.replace(/\s+/g, " ").trim();
    return t
      .split("\n")
      .map((l) => l.trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function stripCorrectPrefix(s) {
    return s
      .replace(
        /^\s*(la risposta corretta è|la risposta corretta e'|le risposte corrette sono|risposta corretta|the correct answers? (is|are)|correct answers?)\s*[:\-–]?\s*/i,
        ""
      )
      .trim();
  }

  function isChecked(input) {
    return !!input && (input.checked || input.hasAttribute("checked"));
  }

  function extractQuestions(doc) {
    const out = [];
    doc.querySelectorAll("div.que").forEach((que, idx) => {
      if (que.classList.contains("description")) return;

      const num =
        textOf(que.querySelector(".info .qno"), { singleLine: true }) ||
        String(idx + 1);
      const text = textOf(que.querySelector(".qtext"));
      const state = textOf(que.querySelector(".info .state"), { singleLine: true });

      const options = [];
      const mine = [];

      const matchTable = que.querySelector("table.answer");
      if (matchTable) {
        let choices = [];
        matchTable.querySelectorAll("tr").forEach((tr) => {
          const stem = textOf(tr.querySelector(".text"), { singleLine: true });
          const sel = tr.querySelector("select");
          if (!stem || !sel) return;
          if (!choices.length) {
            choices = Array.from(sel.querySelectorAll("option"))
              .filter((o) => o.value !== "" && o.value !== "0")
              .map((o) => textOf(o, { singleLine: true }))
              .filter(Boolean);
          }
          options.push(`${stem} → ?`);
          const chosen =
            sel.querySelector("option[selected]") ||
            (sel.selectedOptions && sel.selectedOptions[0]);
          if (chosen && chosen.value !== "" && chosen.value !== "0") {
            mine.push(`${stem} → ${textOf(chosen, { singleLine: true })}`);
          }
        });
        if (choices.length) options.push(`Scelte possibili: ${choices.join(" | ")}`);
      } else {
        que.querySelectorAll(".answer .r0, .answer .r1").forEach((row) => {
          const labelEl =
            row.querySelector('[data-region="answer-label"]') ||
            row.querySelector("label") ||
            row;
          const label = textOf(labelEl, { singleLine: true });
          if (!label) return;
          options.push(label);
          const input = row.querySelector('input[type="radio"], input[type="checkbox"]');
          if (isChecked(input)) mine.push(label);
        });

        if (!options.length) {
          que
            .querySelectorAll('.answer input[type="text"], .ablock input[type="text"]')
            .forEach((inp) => {
              const v = (inp.getAttribute("value") ?? inp.value ?? "").trim();
              if (v) mine.push(v);
            });
        }
      }

      const correct = stripCorrectPrefix(textOf(que.querySelector(".rightanswer")));

      if (!text && !options.length) return;
      out.push({ num, text, state, options, myAnswer: mine.join("; "), correct });
    });
    return out;
  }

  const pageFetch =
    typeof targetWin.fetch === "function"
      ? targetWin.fetch.bind(targetWin)
      : fetch.bind(window);

  async function fetchDoc(url) {
    const res = await pageFetch(url, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    if (!doc.querySelector("div.que")) throw new Error("nessuna domanda nella risposta");
    return doc;
  }

  async function loadReview(setStatus) {
    const url = new URL(targetLoc.href);
    url.hash = "";
    url.searchParams.delete("page");
    url.searchParams.set("showall", "1");
    try {
      setStatus("Carico tutte le domande…");
      const doc = await fetchDoc(url.toString());
      return { questions: extractQuestions(doc), note: "" };
    } catch (e) {
      console.warn("[Moodle Quiz → Prompt AI] showall fallito:", e);
      return {
        questions: extractQuestions(targetDoc),
        note: " (solo questa pagina: caricamento completo non riuscito)",
      };
    }
  }

  function getAttemptPages() {
    const buttons = Array.from(targetDoc.querySelectorAll(".qnbutton"));
    const pages = new Set();
    let anyLink = false;
    buttons.forEach((b) => {
      const href = b.getAttribute("href");
      if (href && href !== "#") anyLink = true;
      const dp = b.getAttribute("data-quiz-page");
      if (dp !== null && dp !== "" && !isNaN(+dp)) {
        pages.add(+dp);
        return;
      }
      if (href) {
        try {
          const p = new URL(href, targetLoc.href).searchParams.get("page");
          pages.add(p === null ? 0 : +p);
        } catch (_) {}
      }
    });
    const sequential = buttons.length > 0 && !anyLink;
    return { pages: Array.from(pages).sort((a, b) => a - b), sequential };
  }

  function currentAttemptPage() {
    const p = new URL(targetLoc.href).searchParams.get("page");
    return p === null ? 0 : +p;
  }

  function attemptPageUrl(n) {
    const url = new URL(targetLoc.href);
    url.hash = "";
    url.searchParams.set("page", String(n));
    return url.toString();
  }

  async function loadAttempt(setStatus) {
    const { pages, sequential } = getAttemptPages();
    const cur = currentAttemptPage();

    if (sequential || pages.length <= 1) {
      return {
        questions: extractQuestions(targetDoc),
        note: sequential ? " (navigazione sequenziale: solo la pagina corrente)" : "",
      };
    }

    const order = pages.filter((p) => p !== cur);
    if (pages.includes(cur)) order.push(cur);

    const byPage = new Map();
    let failed = 0;
    for (let i = 0; i < order.length; i++) {
      const p = order[i];
      setStatus(`Carico pagina ${i + 1} di ${order.length}…`);
      try {
        const doc = await fetchDoc(attemptPageUrl(p));
        byPage.set(p, extractQuestions(doc));
      } catch (e) {
        console.warn(`[Moodle Quiz → Prompt AI] pagina ${p} non caricata:`, e);
        if (p === cur) byPage.set(p, extractQuestions(targetDoc));
        else failed++;
      }
    }

    const seen = new Set();
    const questions = [];
    pages.forEach((p) => {
      (byPage.get(p) || []).forEach((q) => {
        const key = `${q.num}|${q.text}`;
        if (seen.has(key)) return;
        seen.add(key);
        questions.push(q);
      });
    });
    return {
      questions,
      note: failed ? ` (${failed} pagine non caricate)` : "",
    };
  }

  function quizTitle() {
    const h =
      targetDoc.querySelector(".page-header-headings h1") ||
      targetDoc.querySelector("#page-header h1") ||
      targetDoc.querySelector("h1");
    return textOf(h, { singleLine: true });
  }

  function formatQuestion(q, { withAnswers, withState }) {
    const lines = [`Domanda ${q.num}: ${q.text}`];
    q.options.forEach((o) => lines.push(`  - ${o}`));
    if (withState && q.state) lines.push(`Esito: ${q.state}`);
    if (withAnswers) {
      if (q.myAnswer) lines.push(`La mia risposta: ${q.myAnswer}`);
      if (q.correct) lines.push(`Risposta corretta: ${q.correct}`);
    }
    return lines.join("\n");
  }

  function buildPrompt(questions, includeAnswers) {
    const title = quizTitle();
    let intro;
    if (IS_REVIEW) {
      intro = [
        "Ho completato un quiz e voglio capire bene gli argomenti.",
        title ? `Quiz: ${title}` : "",
        "",
        "Per ogni domanda qui sotto:",
        "1. spiega l'argomento e perché la risposta corretta è giusta;",
        includeAnswers
          ? "2. confronta la risposta corretta con la mia e, se ho sbagliato, dimmi dove e perché."
          : "2. indica qual è la risposta corretta.",
        "",
        "Alla fine fai un riassunto degli argomenti che devo ripassare.",
      ];
    } else {
      intro = [
        "Sto facendo un'esercitazione per casa.",
        title ? `Quiz: ${title}` : "",
        "",
        "Per ogni domanda qui sotto dammi la risposta con una breve spiegazione del ragionamento.",
      ];
    }
    const body = questions
      .map((q) =>
        formatQuestion(q, {
          withAnswers: IS_REVIEW ? includeAnswers : true,
          withState: IS_REVIEW && includeAnswers,
        })
      )
      .join("\n\n");
    return (
      intro
        .filter((l, i, a) => l !== "" || a[i - 1] !== "")
        .join("\n")
        .trim() +
      "\n\n" +
      body +
      "\n"
    );
  }

  async function copyText(text, textarea) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {
      console.warn("[Moodle Quiz → Prompt AI] clipboard API fallita:", e);
    }
    textarea.style.display = "block";
    textarea.value = text;
    textarea.focus();
    textarea.select();
    try {
      return document.execCommand("copy");
    } catch (_) {
      return false;
    }
  }

  function buildPanel() {
    const hostDoc = targetDoc.body ? targetDoc : document;
    if (!hostDoc.body || hostDoc.getElementById("mqp-panel")) return;

    const panel = hostDoc.createElement("div");
    panel.id = "mqp-panel";
    panel.style.cssText = [
      "position:fixed",
      "right:16px",
      "bottom:16px",
      "z-index:2147483647",
      "width:300px",
      "background:#fff",
      "color:#1d2125",
      "border:1px solid #c8ccd0",
      "border-radius:8px",
      "box-shadow:0 4px 16px rgba(0,0,0,.18)",
      "padding:10px 12px",
      "font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif",
    ].join(";");

    const head = hostDoc.createElement("div");
    head.style.cssText =
      "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px";
    const title = hostDoc.createElement("strong");
    title.textContent = "Quiz → Prompt AI";
    const toggle = hostDoc.createElement("button");
    toggle.type = "button";
    toggle.textContent = "–";
    toggle.title = "Riduci";
    toggle.style.cssText =
      "border:none;background:none;font-size:16px;cursor:pointer;padding:0 4px;color:#555";
    head.append(title, toggle);

    const body = hostDoc.createElement("div");

    const btn = hostDoc.createElement("button");
    btn.type = "button";
    btn.textContent = "Raccogli e copia";
    btn.style.cssText =
      "width:100%;padding:7px 10px;border:none;border-radius:6px;background:#0f6cbf;color:#fff;font-weight:600;cursor:pointer";

    let includeBox = null;
    const opts = hostDoc.createElement("label");
    if (IS_REVIEW) {
      opts.style.cssText =
        "display:flex;gap:6px;align-items:center;margin-top:8px;cursor:pointer";
      includeBox = hostDoc.createElement("input");
      includeBox.type = "checkbox";
      includeBox.checked = true;
      opts.append(
        includeBox,
        hostDoc.createTextNode("Includi mia risposta + soluzione")
      );
    }

    const status = hostDoc.createElement("div");
    status.style.cssText = "margin-top:8px;min-height:1.4em;color:#444";
    status.textContent = IS_REVIEW ? "Revisione quiz" : "Esercitazione in corso";

    const ta = hostDoc.createElement("textarea");
    ta.readOnly = true;
    ta.style.cssText =
      "display:none;width:100%;height:140px;margin-top:8px;box-sizing:border-box;font:12px/1.35 ui-monospace,Consolas,monospace;resize:vertical";

    body.append(btn);
    if (IS_REVIEW) body.append(opts);
    body.append(status, ta);
    panel.append(head, body);

    toggle.addEventListener("click", () => {
      const hidden = body.style.display === "none";
      body.style.display = hidden ? "" : "none";
      toggle.textContent = hidden ? "–" : "+";
      toggle.title = hidden ? "Riduci" : "Espandi";
    });

    const setStatus = (s) => {
      status.textContent = s;
    };

    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.style.opacity = "0.6";
      ta.style.display = "none";
      try {
        const { questions, note } = IS_REVIEW
          ? await loadReview(setStatus)
          : await loadAttempt(setStatus);

        if (!questions.length) {
          setStatus("⚠️ Nessuna domanda trovata in questa pagina.");
          return;
        }
        const prompt = buildPrompt(
          questions,
          includeBox ? includeBox.checked : false
        );
        const ok = await copyText(prompt, ta);
        if (ok) {
          setStatus(`✅ ${questions.length} domande copiate${note}`);
        } else {
          ta.style.display = "block";
          ta.value = prompt;
          ta.focus();
          ta.select();
          setStatus(
            `⚠️ Copia automatica non riuscita: il testo è selezionato, premi Ctrl+C${note}`
          );
        }
      } catch (e) {
        console.error("[Moodle Quiz → Prompt AI]", e);
        setStatus(`❌ Errore: ${e.message || e}`);
      } finally {
        btn.disabled = false;
        btn.style.opacity = "";
      }
    });

    hostDoc.body.appendChild(panel);
  }

  if (document.body) buildPanel();
  else document.addEventListener("DOMContentLoaded", buildPanel, { once: true });
})();
