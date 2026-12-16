// Renders /api/openapi.json as a browsable reference (no outside libraries: the page's CSP allows only this server).
(async () => {
  const main = document.getElementById("ops"), toc = document.getElementById("toc"), q = document.getElementById("q"), count = document.getElementById("count");
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\n\n/g, "<br>");
  let spec;
  try { spec = await (await fetch("/api/openapi.json")).json(); } catch { main.innerHTML = "<p>The API description could not be loaded.</p>"; return; }
  document.title = `${spec.info.title} – ${spec.info.version}`;
  const ops = [];
  for (const [path, item] of Object.entries(spec.paths)) for (const [m, op] of Object.entries(item)) ops.push({ path, m, op });
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const render = filter => {
    const f = filter.trim().toLowerCase();
    const shown = ops.filter(o => !f || `${o.m} ${o.path} ${o.op.summary} ${o.op.tags[0]} ${o.op.description}`.toLowerCase().includes(f));
    count.textContent = `${shown.length} of ${ops.length} operations`;
    toc.innerHTML = "";
    main.innerHTML = "";
    for (const t of spec.tags) {
      const list = shown.filter(o => o.op.tags[0] === t.name);
      if (!list.length) continue;
      toc.insertAdjacentHTML("beforeend", `<li><a href="#${slug(t.name)}"><span>${esc(t.name)}</span><span class="n">${list.length}</span></a></li>`);
      const sec = document.createElement("section");
      sec.className = "tag"; sec.id = slug(t.name);
      sec.innerHTML = `<h2>${esc(t.name)}</h2><p>${esc(t.description)}</p>` + list.map(({ path, m, op }) => {
        const params = (op.parameters ?? []).map(p => `<code>${esc(p.name)}</code> <span class="count">(${p.in}${p.schema?.enum ? ": " + p.schema.enum.join(", ") : ""})</span>`).join(", ");
        const ex = op.requestBody?.content?.["application/json"]?.example;
        return `<details class="op" id="${esc(op.operationId)}"><summary><span class="m ${m}">${m.toUpperCase()}</span><span class="p">${esc(path)}</span><span class="s">${esc(op.summary)}</span></summary>
          <div class="body"><dl>
            <dt>Who may call it</dt><dd class="who">${md(op.description.split("\n\n").find(x => x.startsWith("**Who")).replace("**Who may call it:** ", ""))}</dd>
            ${params ? `<dt>Parameters</dt><dd>${params}</dd>` : ""}
            ${ex ? `<dt>Example body</dt><dd><pre>${esc(JSON.stringify(ex, null, 2))}</pre></dd>` : ""}
            <dt>Responses</dt><dd>${Object.entries(op.responses).map(([c, r]) => `<code>${c}</code> ${esc(r.description)}`).join("<br>")}</dd>
            <dt>Operation id</dt><dd><code>${esc(op.operationId)}</code></dd>
          </dl></div></details>`;
      }).join("");
      main.appendChild(sec);
    }
    if (!shown.length) main.innerHTML = "<p>No operation matches.</p>";
  };
  render("");
  q.addEventListener("input", () => render(q.value));
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
