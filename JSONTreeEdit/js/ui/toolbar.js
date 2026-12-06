/* js/ui/toolbar.js — Top toolbar (load/save/validate/sample/search) */
(function (global) {
  "use strict";

  var JTE = global.JTE = global.JTE || {};

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function btn(label, cls) {
    var b = el("button", "jte-btn " + (cls || ""));
    b.type = "button";
    b.textContent = label;
    return b;
  }

  function sep() {
    var s = el("span", "jte-toolbar-sep");
    s.setAttribute("aria-hidden", "true");
    return s;
  }

  // Only one dropdown open at a time; any outside click closes it.
  var openMenu = null;
  document.addEventListener("click", function () {
    if (openMenu) { openMenu.hidden = true; openMenu = null; }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && openMenu) { openMenu.hidden = true; openMenu = null; }
  });

  /**
   * A button with a dropdown of actions.
   * items: [{ label, title?, run: fn() }]
   * Returns { wrap, button }.
   */
  function dropdown(label, items, cls) {
    var wrap = el("span", "jte-menu-wrap");
    var button = btn(label + " ▾", cls); // ▾
    button.setAttribute("aria-haspopup", "menu");
    var menu = el("div", "jte-menu");
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    items.forEach(function (it) {
      var item = el("button", "jte-menu-item", it.label);
      item.type = "button";
      item.setAttribute("role", "menuitem");
      if (it.title) item.title = it.title;
      item.addEventListener("click", function (e) {
        e.stopPropagation();
        menu.hidden = true;
        openMenu = null;
        it.run();
      });
      menu.appendChild(item);
    });
    button.addEventListener("click", function (e) {
      e.stopPropagation();
      var willOpen = menu.hidden;
      if (openMenu && openMenu !== menu) openMenu.hidden = true;
      menu.hidden = !willOpen;
      openMenu = willOpen ? menu : null;
    });
    wrap.appendChild(button);
    wrap.appendChild(menu);
    return { wrap: wrap, button: button };
  }

  /**
   * Mount the toolbar into `host`.
   * opts: { onSave: fn(), onValidate: fn() -> { ok, count }, onSearch: fn(query) }
   */
  function mount(host, opts) {
    if (!host) throw new Error("Toolbar.mount: host required");
    opts = opts || {};
    host.innerHTML = "";
    host.classList.add("jte-toolbar");

    // --- Brand / file label ------------------------------------------------
    var brand = el("div", "jte-toolbar-brand");
    var title = el("span", "jte-toolbar-title", "JSON Tree Editor");
    brand.appendChild(title);
    var fileLabel = el("span", "jte-toolbar-file", "no file");
    brand.appendChild(fileLabel);
    var dirtyDot = el("span", "jte-toolbar-dirty", "");
    dirtyDot.title = "Unsaved changes";
    dirtyDot.hidden = true;
    brand.appendChild(dirtyDot);
    host.appendChild(brand);

    // --- Action buttons -----------------------------------------------------
    var actions = el("div", "jte-toolbar-actions");

    var newMenu = dropdown("New", [
      { label: "Empty object  { }", title: "Start a new document whose root is an object",
        run: function () { JTE.Commands.newDocument("object"); } },
      { label: "Empty array  [ ]", title: "Start a new document whose root is an array",
        run: function () { JTE.Commands.newDocument("array"); } }
    ]);
    newMenu.button.title = "Create a new JSON document";
    actions.appendChild(newMenu.wrap);

    var loadBtn = btn("Load", "jte-btn-primary");
    var fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.className = "jte-hidden-input";
    fileInput.id = "jte-file-input";
    loadBtn.addEventListener("click", function () { fileInput.click(); });
    actions.appendChild(loadBtn);
    actions.appendChild(fileInput);

    var saveBtn = btn("Save");
    saveBtn.addEventListener("click", function () {
      if (!JTE.State.loaded) { JTE.Toast.info("Nothing to save yet."); return; }
      if (opts.onSave) opts.onSave();
      else if (JTE.Saver) JTE.Saver.save();
    });
    actions.appendChild(saveBtn);
    actions.appendChild(sep());

    // Validate — the button face shows the result (✔ valid / ✖ N issues)
    // until the document changes.
    var validateBtn = btn("");
    var validateLabel = el("span", "", "Validate");
    var validateMark = el("span", "jte-validate-mark", "");
    validateMark.setAttribute("aria-hidden", "true");
    validateBtn.appendChild(validateLabel);
    validateBtn.appendChild(validateMark);

    function setValidateState(res) {
      validateBtn.classList.remove("jte-btn-valid", "jte-btn-invalid");
      validateMark.textContent = "";
      validateBtn.title = "Check the document for problems";
      validateBtn.setAttribute("aria-label", "Validate");
      if (!res) return;
      if (res.ok) {
        validateBtn.classList.add("jte-btn-valid");
        validateMark.textContent = "✔"; // ✔
        validateBtn.title = "Valid. Edit the document to re-check.";
        validateBtn.setAttribute("aria-label", "Validate (document is valid)");
      } else {
        validateBtn.classList.add("jte-btn-invalid");
        validateMark.textContent = "✖" + (res.count > 1 ? " " + res.count : ""); // ✖
        validateBtn.title = res.message || "Validation failed";
        validateBtn.setAttribute("aria-label", "Validate (" + (res.count || 1) + " problem(s) found)");
      }
    }
    setValidateState(null);

    validateBtn.addEventListener("click", function () {
      if (!JTE.State.loaded) { JTE.Toast.info("Load a document first."); return; }
      var res = opts.onValidate ? opts.onValidate() : JTE.Commands.validate();
      setValidateState(res || null);
    });
    actions.appendChild(validateBtn);

    // Insert — add containers / keys into the selected node.
    var insertMenu = dropdown("Insert", [
      { label: "Key (single value)", title: "Add a key with an empty string value",
        run: function () { JTE.Commands.insert("key"); } },
      { label: "Object  { }", title: "Add an empty object",
        run: function () { JTE.Commands.insert("object"); } },
      { label: "Array  [ ]", title: "Add an empty array",
        run: function () { JTE.Commands.insert("array"); } },
      { label: "Table  (array of rows)", title: "Add an array of objects with the columns you name",
        run: function () { JTE.Commands.insert("table"); } }
    ]);
    insertMenu.button.title = "Insert into the selected object/array (or the selected value's parent)";
    actions.appendChild(insertMenu.wrap);
    actions.appendChild(sep());

    // Sample dropdown — only enabled when fetch is available.
    var samples = dropdown("Samples", [
      { file: "sample-tree.json", label: "Nested tree" },
      { file: "sample-table.json", label: "Table (array of objects)" }
    ].map(function (s) {
      return { label: s.label, run: function () { JTE.Loader.loadSample(s.file); } };
    }));
    var sampleBtn = samples.button;
    if (JTE.Loader && !JTE.Loader.canFetch()) {
      sampleBtn.disabled = true;
      sampleBtn.title = "Samples require GitHub Pages (http/https). Paste JSON instead.";
    }
    actions.appendChild(samples.wrap);

    var clearBtn = btn("Close");
    clearBtn.addEventListener("click", function () {
      if (!JTE.State.loaded) return;
      if (JTE.State.dirty && !global.confirm("Discard unsaved changes?")) return;
      JTE.State.clearDocument();
    });
    actions.appendChild(clearBtn);

    host.appendChild(actions);

    // --- Search -------------------------------------------------------------
    var search = el("div", "jte-toolbar-search");
    var searchIcon = el("span", "jte-search-icon", "\u2315"); // ⌕
    searchIcon.setAttribute("aria-hidden", "true");
    search.appendChild(searchIcon);

    var searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "jte-search-input";
    searchInput.placeholder = "Search keys…";
    searchInput.setAttribute("aria-label", "Search keys");
    search.appendChild(searchInput);

    var searchCount = el("span", "jte-search-count", "");
    search.appendChild(searchCount);

    var searchClear = btn("✕", "jte-btn-tiny jte-search-clear");
    searchClear.hidden = true;
    search.appendChild(searchClear);

    host.appendChild(search);

    // --- Wiring -------------------------------------------------------------

    JTE.Loader.fromFileInput(fileInput);

    // App shell is the drop zone. app.js mounts the toolbar into the shell,
    // so its parentElement is the natural target.
    if (host.parentElement) {
      JTE.Loader.enableDropZone(host.parentElement);
    }

    function runSearch() {
      var q = searchInput.value.trim();
      if (opts.onSearch) opts.onSearch(q);
      else JTE.TreeView.applyFilter(q);
      searchClear.hidden = !q;
    }

    var debounceTimer = null;
    searchInput.addEventListener("input", function () {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runSearch, 120);
    });
    searchInput.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        searchInput.value = "";
        runSearch();
        searchInput.blur();
      } else if (e.key === "Enter") {
        e.preventDefault();
        runSearch();
      }
    });
    searchClear.addEventListener("click", function () {
      searchInput.value = "";
      runSearch();
      searchInput.focus();
    });

    // --- State reactions ----------------------------------------------------

    function refreshFileLabel() {
      var name = JTE.State.fileName || (JTE.State.loaded ? "untitled.json" : "no file");
      fileLabel.textContent = name;
      fileLabel.title = name;
    }
    function refreshDirty() {
      dirtyDot.hidden = !JTE.State.dirty;
      var base = JTE.State.fileName || (JTE.State.loaded ? "untitled.json" : "no file");
      document.title = (JTE.State.dirty ? "• " : "") + base + " — JSON Tree Editor";
    }
    function refreshEnabled() {
      var loaded = JTE.State.loaded;
      saveBtn.disabled = !loaded;
      validateBtn.disabled = !loaded;
      insertMenu.button.disabled = !loaded;
      clearBtn.disabled = !loaded;
      searchInput.disabled = !loaded;
    }

    // A ✔/✖ result is only true for the document it was computed on.
    JTE.State.on("data:changed", function () { setValidateState(null); });
    JTE.State.on("document:cleared", function () { setValidateState(null); });

    JTE.State.on("document:loaded", function () {
      setValidateState(null);
      refreshFileLabel(); refreshDirty(); refreshEnabled();
      searchInput.value = "";
      searchCount.textContent = "";
      searchClear.hidden = true;
    });
    JTE.State.on("document:cleared", function () {
      refreshFileLabel(); refreshDirty(); refreshEnabled();
      searchCount.textContent = "";
      searchClear.hidden = true;
    });
    JTE.State.on("dirty:changed", function () { refreshDirty(); });
    JTE.State.on("search:changed", function (p) {
      if (p.query) searchCount.textContent = p.matches.length + " hit(s)";
      else searchCount.textContent = "";
    });

    // --- Keyboard shortcuts -------------------------------------------------

    document.addEventListener("keydown", function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      var key = e.key.toLowerCase();
      if (key === "o") { e.preventDefault(); fileInput.click(); }
      else if (key === "s") {
        e.preventDefault();
        if (JTE.State.loaded) (opts.onSave || (JTE.Saver && JTE.Saver.save))();
      } else if (key === "f") {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
    });

    // Warn on unload if dirty.
    global.addEventListener("beforeunload", function (e) {
      if (!JTE.State.dirty) return;
      e.preventDefault();
      e.returnValue = "";
    });

    refreshFileLabel();
    refreshDirty();
    refreshEnabled();

    return {
      searchInput: searchInput,
      focusSearch: function () { searchInput.focus(); searchInput.select(); }
    };
  }

  JTE.Toolbar = { mount: mount };
})(window);