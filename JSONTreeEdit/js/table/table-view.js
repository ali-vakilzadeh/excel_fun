/* js/table/table-view.js — Editable grid for array-of-objects */
(function (global) {
  "use strict";

  var JTE = global.JTE = global.JTE || {};

  function isContainer(v) { return v !== null && typeof v === "object"; }

  function typeTag(v) {
    if (v === null || v === undefined) return "null";
    if (Array.isArray(v)) return "array[" + v.length + "]";
    if (typeof v === "object") return "object{" + Object.keys(v).length + "}";
    return typeof v;
  }

  function cellText(v) {
    if (v === null || v === undefined) return "";
    if (isContainer(v)) return JSON.stringify(v);
    return String(v);
  }

  /**
   * Render a table view into `host`.
   * opts: { path, value (array), onChange(path, newValue), onDelete(path), onSelect(path) }
   * Returns a cleanup function.
   */
  function render(host, opts) {
    host.innerHTML = "";
    host.classList.add("jte-table-view");

    var basePath = opts.path.slice();
    var onChange = opts.onChange || function () {};
    var onDelete = opts.onDelete || function () {};
    var onSelect = opts.onSelect || function () {};

    // Re-derive the verdict each time we render; data may have changed shape.
    var verdict = JTE.TableDetect.detect(opts.value);
    if (!verdict.isTable) {
      // Defensive: caller shouldn't have routed here, but fall back cleanly.
      host.innerHTML = "";
      if (JTE.ObjectView) {
        return JTE.ObjectView.render(host, opts);
      }
      return function () {};
    }

    var columns = verdict.columns.slice();

    // --- Header -------------------------------------------------------------
    var header = document.createElement("div");
    header.className = "jte-object-header";

    var title = document.createElement("h2");
    title.className = "jte-pane-title";
    title.textContent = "Table";
    header.appendChild(title);

    var count = document.createElement("span");
    count.className = "jte-pane-subtitle";
    count.textContent = verdict.rowCount + " row(s) × " + columns.length + " column(s)";
    header.appendChild(count);

    var headerActions = document.createElement("span");
    headerActions.className = "jte-header-actions";

    var addColBtn = document.createElement("button");
    addColBtn.type = "button";
    addColBtn.className = "jte-btn jte-btn-small";
    addColBtn.textContent = "+ Add column";
    addColBtn.addEventListener("click", addColumn);
    headerActions.appendChild(addColBtn);

    var addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "jte-btn jte-btn-small";
    addBtn.textContent = "+ Add row";
    addBtn.addEventListener("click", addRow);
    headerActions.appendChild(addBtn);

    header.appendChild(headerActions);

    host.appendChild(header);

    // --- Table --------------------------------------------------------------
    var wrap = document.createElement("div");
    wrap.className = "jte-table-wrap";
    host.appendChild(wrap);

    var table = document.createElement("table");
    table.className = "jte-grid";
    wrap.appendChild(table);

    var thead = document.createElement("thead");
    var headRow = document.createElement("tr");
    var thIndex = document.createElement("th");
    thIndex.className = "jte-grid-index";
    thIndex.textContent = "#";
    headRow.appendChild(thIndex);
    var ths = [];
    columns.forEach(function (col) {
      var th = document.createElement("th");
      th.title = col;
      var name = document.createElement("span");
      name.className = "jte-col-name";
      name.textContent = col;
      th.appendChild(name);
      var delCol = document.createElement("button");
      delCol.type = "button";
      delCol.className = "jte-col-delete";
      delCol.title = "Delete column \"" + col + "\"";
      delCol.setAttribute("aria-label", "Delete column " + col);
      delCol.textContent = "✕"; // ✕
      delCol.addEventListener("click", function () { deleteColumn(col); });
      th.appendChild(delCol);
      var grip = document.createElement("span");
      grip.className = "jte-col-grip";
      th.appendChild(grip);
      headRow.appendChild(th);
      ths.push(th);
    });
    var thAct = document.createElement("th");
    thAct.className = "jte-grid-actions";
    thAct.textContent = "";
    headRow.appendChild(thAct);
    thead.appendChild(headRow);
    table.appendChild(thead);

    var tbody = document.createElement("tbody");
    table.appendChild(tbody);

    // --- Row building -------------------------------------------------------

    function currentArray() {
      var res = JTE.Path.getByPath(JTE.State.root, basePath);
      return res.found && Array.isArray(res.value) ? res.value : [];
    }

    function renderBody() {
      tbody.innerHTML = "";
      var arr = currentArray();
      for (var r = 0; r < arr.length; r++) {
        tbody.appendChild(buildRow(r, arr[r]));
      }
    }

    function buildRow(rowIndex, rowValue) {
      var tr = document.createElement("tr");
      tr.dataset.row = String(rowIndex);

      var tdIdx = document.createElement("td");
      tdIdx.className = "jte-grid-index";
      tdIdx.textContent = String(rowIndex);
      tr.appendChild(tdIdx);

      columns.forEach(function (col) {
        var td = document.createElement("td");
        td.className = "jte-grid-cell";
        td.dataset.col = col;

        var has = Object.prototype.hasOwnProperty.call(rowValue, col);
        var v = has ? rowValue[col] : undefined;

        if (isContainer(v)) {
          var tag = document.createElement("span");
          tag.className = "jte-type-tag";
          tag.textContent = typeTag(v);
          td.appendChild(tag);

          var openBtn = document.createElement("button");
          openBtn.type = "button";
          openBtn.className = "jte-btn jte-btn-tiny";
          openBtn.textContent = "Open →";
          openBtn.addEventListener("click", function () {
            onSelect(basePath.concat([rowIndex, col]));
          });
          td.appendChild(openBtn);
          td.classList.add("jte-cell-nested");
        } else {
          var isNum = typeof v === "number";
          var input = document.createElement(isNum ? "input" : "textarea");
          if (isNum) { input.type = "number"; input.step = "any"; }
          else JTE.TextField.enhance(input);
          input.className += " jte-cell-input";
          input.value = v === null || v === undefined ? "" : String(v);
          if (v === null || v === undefined) {
            input.placeholder = has ? "null" : "(missing)";
            input.classList.add(has ? "jte-value-null" : "jte-value-missing");
          }
          input.addEventListener("blur", function () {
            commitCell(rowIndex, col, v, has, input);
          });
          input.addEventListener("keydown", function (e) {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); input.blur(); }
            else if (e.key === "Escape") {
              input.value = v === null || v === undefined ? "" : String(v);
              input.blur();
            }
          });
          td.appendChild(input);
        }
        tr.appendChild(td);
      });

      var tdAct = document.createElement("td");
      tdAct.className = "jte-grid-actions";
      var delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "jte-btn jte-btn-tiny jte-btn-danger";
      delBtn.title = "Delete row";
      delBtn.textContent = "✕";
      delBtn.addEventListener("click", function () {
        onDelete(basePath.concat([rowIndex]));
      });
      tdAct.appendChild(delBtn);
      tr.appendChild(tdAct);

      return tr;
    }

    // --- Cell commit --------------------------------------------------------

    function commitCell(rowIndex, col, oldValue, hadKey, input) {
      var raw = input.value;
      var next;

      if (typeof oldValue === "number") {
        if (raw.trim() === "") {
          input.value = String(oldValue);
          return;
        }
        var n = Number(raw);
        if (!isFinite(n)) { input.classList.add("jte-input-invalid"); return; }
        input.classList.remove("jte-input-invalid");
        next = n;
      } else if (typeof oldValue === "boolean") {
        next = raw === "true";
      } else if (oldValue === null || oldValue === undefined) {
        // Infer type from content: empty keeps null, numeric stays number.
        if (raw === "") next = null;
        else if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(raw.trim())) next = Number(raw);
        else next = raw;
      } else {
        next = raw;
      }

      if (next === oldValue && hadKey) return;

      JTE.TableEdit.setCell(JTE.State.root, basePath, rowIndex, col, next);
      JTE.State.notifyChange(basePath.concat([rowIndex, col]), { replace: true });
    }

    // --- Row actions --------------------------------------------------------

    function addRow() {
      var arr = currentArray();
      // Blank row with every column present as "" so the grid stays uniform.
      var blank = {};
      columns.forEach(function (c) { blank[c] = ""; });
      JTE.Path.insertByPath(JTE.State.root, basePath, null, blank);
      JTE.State.notifyChange(basePath, { replace: true });
    }

    function addColumn() {
      var base = "column", name = base, i = 1;
      while (columns.indexOf(name) !== -1) name = base + i++;
      var raw = global.prompt("Name of the new column:", name);
      if (raw === null) return;
      var col = raw.trim();
      if (!col) { JTE.Toast.error("Column name cannot be empty."); return; }
      if (columns.indexOf(col) !== -1) { JTE.Toast.error("Column \"" + col + "\" already exists."); return; }
      var res = JTE.TableEdit.addColumn(JTE.State.root, basePath, col, "");
      if (!res.ok) { JTE.Toast.error("Could not add column: " + res.reason); return; }
      JTE.State.notifyChange(basePath, { replace: true });
    }

    function deleteColumn(col) {
      if (!global.confirm("Delete column \"" + col + "\" from every row?")) return;
      var res = JTE.TableEdit.deleteColumn(JTE.State.root, basePath, col);
      if (!res.ok) { JTE.Toast.error("Could not delete column: " + res.reason); return; }
      JTE.State.notifyChange(basePath, { replace: true });
    }

    renderBody();

    // --- Column resizing ------------------------------------------------------
    // Freeze the auto-computed widths into a <colgroup>, then let the user
    // drag the grip at the right edge of each header to change them.
    var colEls = [];
    var fixedCols = [];  // [index col, ...data cols, actions col]
    (function setupResize() {
      var colgroup = document.createElement("colgroup");
      var widths = [thIndex.offsetWidth || 48];
      ths.forEach(function (th) {
        widths.push(Math.min(Math.max(th.offsetWidth || 0, 120), 360));
      });
      widths.push(thAct.offsetWidth || 40);
      widths.forEach(function (w) {
        var c = document.createElement("col");
        c.style.width = w + "px";
        colgroup.appendChild(c);
        colEls.push(c);
        fixedCols.push(w);
      });
      table.insertBefore(colgroup, thead);
      table.style.tableLayout = "fixed";
      applyTableWidth();
    })();

    function applyTableWidth() {
      var sum = 0;
      fixedCols.forEach(function (w) { sum += w; });
      table.style.width = sum + "px";
    }

    ths.forEach(function (th, i) {
      var grip = th.querySelector(".jte-col-grip");
      var idx = i + 1; // offset by the index column
      grip.addEventListener("pointerdown", function (e) {
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        var startX = e.clientX, startW = fixedCols[idx];
        grip.classList.add("jte-col-grip-active");
        function move(ev) {
          var w = Math.max(60, startW + ev.clientX - startX);
          fixedCols[idx] = w;
          colEls[idx].style.width = w + "px";
          applyTableWidth();
        }
        function up() {
          grip.classList.remove("jte-col-grip-active");
          grip.removeEventListener("pointermove", move);
          grip.removeEventListener("pointerup", up);
          grip.removeEventListener("pointercancel", up);
        }
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", up);
        grip.addEventListener("pointercancel", up);
      });
    });

    // Re-render body if data changes within this array.
    var off = JTE.State.on("data:changed", function (p) {
      if (JTE.Path.isPrefix(basePath, p.path)) {
        renderBody();
      }
    });

    return function cleanup() {
      off();
      host.classList.remove("jte-table-view");
      host.innerHTML = "";
    };
  }

  JTE.TableView = { render: render };
})(window);