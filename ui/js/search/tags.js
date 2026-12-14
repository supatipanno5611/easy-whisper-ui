// 태그: 통화 머리에 붙이기·떼기(자동 완성), 왼쪽 목록에 태그 필터 칩(list.js 의 FILTERS 확장).
import { $, el, toast } from "../dom.js";
import { on } from "../bus.js";
import { state } from "../state.js";
import { FILTERS, rerenderList } from "../list.js";
import { tagsOf, tagList, hasTag, attachTag, detachTag, refreshTags } from "./store.js";

const LIST_TAGS = 5; // 왼쪽 목록에 칩으로 보일 태그 수 (많이 쓴 순)

// ---------- 통화 머리 ----------

let row = null; // .tag-row
let editing = false;

function ensureRow() {
  if (row && row.isConnected) return row;
  row = el("div", "tag-row");
  row.setAttribute("aria-label", "태그");
  $("meta").after(row);
  return row;
}

function renderHeadTags() {
  const box = ensureRow();
  const id = state.selectedId;
  if (id == null) {
    box.replaceChildren();
    return;
  }
  if (editing) return; // 입력 중에는 다시 그리지 않는다 (입력이 끝나면 그린다)
  const nodes = tagsOf(id).map((name) => {
    const chip = el("span", "tag-chip removable");
    const x = el("button", "tag-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", `태그 ${name} 떼기`);
    x.title = "태그를 떼요";
    x.addEventListener("click", async () => {
      try {
        await detachTag(id, name);
      } catch (err) {
        toast(`태그를 떼지 못했어요: ${err}`);
      }
    });
    chip.append(`#${name}`, x);
    return chip;
  });
  const add = el("button", "text-btn tag-add", "태그 달기");
  add.type = "button";
  add.id = "tag-add";
  add.addEventListener("click", () => startEditing());
  box.replaceChildren(...nodes, add);
}

/** "태그 달기" 를 입력칸으로 바꾼다. 팔레트 명령에서도 부른다. */
export function startEditing() {
  const id = state.selectedId;
  if (id == null) return;
  ensureRow();
  if (!row.querySelector(".tag-add")) renderHeadTags();
  editing = true;
  const add = row.querySelector(".tag-add");
  const wrap = el("span", "tag-edit");
  const input = el("input", "tag-input");
  input.type = "text";
  input.placeholder = "태그 이름을 적어요";
  input.setAttribute("aria-label", "달 태그");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", "tag-suggest");
  input.autocomplete = "off";
  input.spellcheck = false;
  const list = el("ul", "tag-suggest");
  list.id = "tag-suggest";
  list.setAttribute("role", "listbox");
  wrap.append(input, list);
  add.replaceWith(wrap);
  input.focus();

  let options = [];
  let active = -1;
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    options = tagList()
      .map((t) => t.name)
      .filter((name) => !hasTag(id, name) && (!q || name.toLowerCase().includes(q)))
      .slice(0, 8);
    if (active >= options.length) active = options.length - 1;
    list.replaceChildren(
      ...options.map((name, i) => {
        const li = el("li", "", `#${name}`);
        li.id = `tag-opt-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === active));
        li.addEventListener("pointerdown", (event) => {
          event.preventDefault(); // 입력칸 포커스를 잃지 않게
          commit(name);
        });
        return li;
      }),
    );
    list.hidden = options.length === 0;
    input.setAttribute("aria-expanded", String(options.length > 0));
    input.setAttribute("aria-activedescendant", active >= 0 ? `tag-opt-${active}` : "");
  };

  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    editing = false;
    renderHeadTags();
  };
  const commit = async (name, keepOpen = false) => {
    const value = (name ?? input.value).trim().replace(/^#/, "");
    if (!value) return finish();
    try {
      await attachTag(id, value);
    } catch (err) {
      toast(`태그를 달지 못했어요: ${err}`);
    }
    if (keepOpen && state.selectedId === id) {
      input.value = "";
      active = -1;
      draw();
      input.focus();
    } else {
      finish();
      $("tag-add")?.focus();
    }
  };

  input.addEventListener("input", () => {
    active = -1;
    draw();
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!options.length) return;
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + options.length + 1) % (options.length + 1);
      if (active === options.length) active = -1;
      draw();
    } else if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commit(active >= 0 ? options[active] : null, event.key === ",");
    } else if (event.key === "Tab" && active >= 0) {
      event.preventDefault();
      input.value = options[active];
      active = -1;
      draw();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish();
      $("tag-add")?.focus();
    } else if (event.key === "Backspace" && !input.value) {
      const mine = tagsOf(id);
      if (mine.length) detachTag(id, mine[mine.length - 1]).catch((err) => toast(String(err)));
    }
  });
  input.addEventListener("blur", () => setTimeout(() => {
    if (!done && document.activeElement !== input) {
      if (input.value.trim()) commit(null);
      else finish();
    }
  }, 0));
  draw();
}

// ---------- 왼쪽 목록 필터 ----------

function syncListFilters() {
  for (let i = FILTERS.length - 1; i >= 0; i--) if (FILTERS[i].key.startsWith("tag:")) FILTERS.splice(i, 1);
  for (const t of tagList().slice(0, LIST_TAGS)) {
    FILTERS.push({ key: `tag:${t.name}`, label: `#${t.name}`, test: (r) => hasTag(r.id, t.name), tag: true });
  }
  if (!FILTERS.some((f) => f.key === state.filter)) state.filter = "all";
  rerenderList();
}

export function initTags() {
  on("select", ({ changed }) => {
    if (changed) editing = false;
    renderHeadTags();
  });
  on("tags", () => {
    renderHeadTags();
    syncListFilters();
  });
  refreshTags();
}
