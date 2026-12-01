/* pasta-conectada.js — lê uma pasta do PC/OneDrive no navegador (File System Access API), lembra e reconecta. */
(function (global) {
  function criaPastaConectada(op) {
    const escopo = op.escopo, exts = (op.extensoes || []).map(e => e.toLowerCase()), maxNiveis = op.maxNiveis || 6;
    const DB = escopo + "_pasta_db", CHAVE = escopo + "_pasta";
    const api = { aoAvisar: () => {}, handle: null };
    const avisa = (t, e) => { try { api.aoAvisar(t, !!e); } catch (_) {} };
    let modoSeguro = false, fila = Promise.resolve();

    function idb(modo, fn) {
      return new Promise((ok, falha) => {
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore("h");
        r.onerror = () => falha(r.error);
        r.onsuccess = () => { const tx = r.result.transaction("h", modo); const q = fn(tx.objectStore("h"));
          tx.oncomplete = () => ok(q && q.result); tx.onerror = () => falha(tx.error); };
      });
    }
    const guarda = h => idb("readwrite", s => s.put(h, CHAVE)).catch(() => {});
    const recupera = () => idb("readonly", s => s.get(CHAVE)).catch(() => null);

    async function listar(dir, prefixo, nivel, saida) {
      for await (const [nome, h] of dir.entries()) {
        if (nome.startsWith(".")) continue;
        if (h.kind === "directory") { if (nivel < maxNiveis) await listar(h, prefixo + nome + "/", nivel + 1, saida); continue; }
        const n = nome.toLowerCase(); if (nome.startsWith("~$")) continue;
        if (exts.length && !exts.some(e => n.endsWith(e))) continue;
        try { const f = await h.getFile(); saida.push({ nome: prefixo + nome, arquivo: f, handle: h, tamanho: f.size, modificado: f.lastModified }); }
        catch (e) { avisa("Não consegui abrir " + prefixo + nome + " (o OneDrive pode estar baixando). Tente de novo.", true); }
      }
      return saida;
    }
    async function abrir(h) {
      try { const arquivos = await listar(h, "", 1, []); api.handle = h;
        const gravavel = (await h.queryPermission({ mode: "readwrite" })) === "granted";
        return { pasta: h.name, gravavel, arquivos };
      } catch (e) {
        if (e && (e.name === "NotFoundError" || e.name === "NotReadableError")) avisa("A pasta foi renomeada ou movida. Escolha a pasta de novo.", true);
        else avisa("Erro ao ler a pasta: " + (e && e.message), true);
        return null;
      }
    }
    api.suportado = () => "showDirectoryPicker" in global;
    api.escolher = async function () {
      if (!api.suportado()) return api.escolherClassico();
      let apareceu = false;
      const t = setTimeout(() => { if (!apareceu) { modoSeguro = true; avisa("A janela de escolha não apareceu (OneDrive travado?). Na próxima tentativa ela abre na Área de Trabalho.", true); } }, 4000);
      try {
        const opc = { id: escopo.slice(0, 32), mode: "read" }; if (modoSeguro) { delete opc.id; opc.startIn = "desktop"; }
        const p = global.showDirectoryPicker(opc); apareceu = true; const h = await p; clearTimeout(t);
        await guarda(h); return await abrir(h);
      } catch (e) { clearTimeout(t); if (e && e.name === "AbortError") return null; avisa("Não consegui abrir a janela: " + e.message, true); return null; }
    };
    api.escolherClassico = function () {
      return new Promise(ok => {
        const i = document.createElement("input"); i.type = "file"; i.webkitdirectory = true; i.multiple = true;
        i.onchange = () => { const arquivos = [...i.files].filter(f => { const n = f.name.toLowerCase();
            const cam = f.webkitRelativePath || f.name; return !cam.split("/").some(p => p.startsWith(".")) && !f.name.startsWith("~$") && (!exts.length || exts.some(e => n.endsWith(e))); })
          .map(f => ({ nome: (f.webkitRelativePath || f.name).split("/").slice(1).join("/") || f.name, arquivo: f, handle: null, tamanho: f.size, modificado: f.lastModified }));
          ok({ pasta: (i.files[0] && (i.files[0].webkitRelativePath || "").split("/")[0]) || "pasta", gravavel: false, arquivos }); };
        i.click();
      });
    };
    api.reconectarAoAbrir = async function (processa, seletorBotao) {
      try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {}
      if (!api.suportado()) return;
      const h = await recupera(); if (!h) return;
      if ((await h.queryPermission({ mode: "read" })) === "granted") { const r = await abrir(h); if (r) processa(r); return; }
      avisa("Clique em qualquer lugar da página para reabrir a pasta “" + h.name + "”.");
      const umClique = async () => { document.removeEventListener("click", umClique, true);
        try { if ((await h.requestPermission({ mode: "read" })) === "granted") { const r = await abrir(h); if (r) processa(r); } }
        catch (e) { avisa("Não consegui reabrir a pasta. Use o botão para escolher de novo.", true); }
      };
      document.addEventListener("click", umClique, true);
      const b = seletorBotao && document.querySelector(seletorBotao); if (b) b.title = "Pasta lembrada: " + h.name;
    };
    api.lerConteudo = async function (item, tentativas = 4) {
      for (let k = 0; k < tentativas; k++) {
        try { const f = item.handle ? await item.handle.getFile() : item.arquivo; return await f.arrayBuffer(); }
        catch (e) { if (k === tentativas - 1) throw e; await new Promise(r => setTimeout(r, 800 * (k + 1))); }
      }
    };
    async function podeGravar() { const h = api.handle; if (!h) throw new Error("Sem pasta gravável");
      if ((await h.queryPermission({ mode: "readwrite" })) !== "granted" && (await h.requestPermission({ mode: "readwrite" })) !== "granted") throw new Error("Gravação negada"); return h; }
    api.gravarArquivo = (nome, conteudo) => (fila = fila.then(async () => { const h = await podeGravar();
      const w = await (await h.getFileHandle(nome, { create: true })).createWritable(); await w.write(conteudo); await w.close(); }));
    api.atualizarJson = (nome, altera) => (fila = fila.then(async () => { const h = await podeGravar(); let d = {};
      try { d = JSON.parse(await (await (await h.getFileHandle(nome)).getFile()).text()); } catch (_) {}
      altera(d); const w = await (await h.getFileHandle(nome, { create: true })).createWritable(); await w.write(JSON.stringify(d, null, 2)); await w.close(); return d; }));
    return api;
  }
  global.criaPastaConectada = criaPastaConectada;
})(window);
