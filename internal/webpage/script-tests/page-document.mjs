// A small HTML document for driving the operator page's script under Node,
// which has no DOM of its own and the repository takes no dependency to give
// it one. It parses the pages the service renders and offers the part of the
// DOM the script calls: elements and text, attribute selectors, events that
// bubble to the document, focus, and the input's value. What it does not
// model (layout, styles, animation) reads as nothing on screen.

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#34": '"' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
  });
}

function escapeText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

// ---- Nodes ------------------------------------------------------------------

class Node {
  constructor(ownerDocument, nodeType) {
    this.ownerDocument = ownerDocument;
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    this._listeners = new Map();
  }

  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get children() { return this.childNodes.filter((node) => node.nodeType === 1); }

  get textContent() {
    if (this.nodeType === 3 || this.nodeType === 8) return this.nodeValue;
    return this.childNodes.filter((node) => node.nodeType !== 8).map((node) => node.textContent).join("");
  }

  set textContent(text) {
    if (this.nodeType === 3 || this.nodeType === 8) {
      this.nodeValue = String(text);
      return;
    }
    this._detachChildren();
    if (text !== "") this.appendChild(new Text(this.ownerDocument, String(text)));
  }

  _detachChildren() {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
  }

  _detach(node) {
    if (node.parentNode) {
      const siblings = node.parentNode.childNodes;
      siblings.splice(siblings.indexOf(node), 1);
      node.parentNode = null;
    }
  }

  appendChild(node) {
    return this.insertBefore(node, null);
  }

  insertBefore(node, reference) {
    if (reference && reference.parentNode !== this) throw new Error("insertBefore: reference is not a child");
    if (node === reference) return node;
    this._detach(node);
    const at = reference ? this.childNodes.indexOf(reference) : this.childNodes.length;
    this.childNodes.splice(at, 0, node);
    node.parentNode = this;
    return node;
  }

  removeChild(node) {
    if (node.parentNode !== this) throw new Error("removeChild: not a child");
    this._detach(node);
    this.ownerDocument._forgetFocusWithin(node);
    return node;
  }

  replaceChild(node, old) {
    this.insertBefore(node, old);
    return this.removeChild(old);
  }

  contains(node) {
    for (let at = node; at; at = at.parentNode) {
      if (at === this) return true;
    }
    return false;
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const list = this._listeners.get(type);
    if (list) this._listeners.set(type, list.filter((entry) => entry !== listener));
  }

  dispatchEvent(event) {
    event.target = this;
    for (let at = this; at && !event._stopped; at = at.parentNode) {
      event.currentTarget = at;
      for (const listener of at._listeners.get(event.type) || []) listener.call(at, event);
      if (!event.bubbles) break;
    }
    return !event.defaultPrevented;
  }

  querySelectorAll(selector) {
    const list = parseSelectorList(selector);
    const found = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (list.some((complex) => matchesComplex(child, complex))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class Text extends Node {
  constructor(ownerDocument, value) {
    super(ownerDocument, 3);
    this.nodeValue = value;
  }
}

class Comment extends Node {
  constructor(ownerDocument, value) {
    super(ownerDocument, 8);
    this.nodeValue = value;
  }
}

class ClassList {
  constructor(element) { this.element = element; }
  _all() { return (this.element.getAttribute("class") || "").split(/\s+/).filter(Boolean); }
  _set(names) { this.element.setAttribute("class", names.join(" ")); }
  contains(name) { return this._all().includes(name); }
  add(...names) { const all = this._all(); for (const name of names) if (!all.includes(name)) all.push(name); this._set(all); }
  remove(...names) { if (this.element.hasAttribute("class")) this._set(this._all().filter((name) => !names.includes(name))); }
  toggle(name, force) {
    const on = force === undefined ? !this.contains(name) : !!force;
    if (on) this.add(name); else this.remove(name);
    return on;
  }
}

class Element extends Node {
  constructor(ownerDocument, localName) {
    super(ownerDocument, 1);
    this.localName = localName.toLowerCase();
    this._attributes = [];
    this.classList = new ClassList(this);
    this.style = {};
    this.inert = false;
    this._value = null;
    this.selectionStart = null;
    this.selectionEnd = null;
  }

  get tagName() { return this.localName.toUpperCase(); }
  get attributes() { return this._attributes.map(({ name, value }) => ({ name, value })); }
  get id() { return this.getAttribute("id") || ""; }
  set id(id) { this.setAttribute("id", id); }
  get className() { return this.getAttribute("class") || ""; }
  set className(value) { this.setAttribute("class", value); }
  get hidden() { return this.hasAttribute("hidden"); }
  set hidden(on) { if (on) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get checked() { return this.hasAttribute("checked"); }
  set checked(on) { if (on) this.setAttribute("checked", ""); else this.removeAttribute("checked"); }
  get disabled() { return this.hasAttribute("disabled"); }
  set disabled(on) { if (on) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get open() { return this.hasAttribute("open"); }
  set open(on) { if (on) this.setAttribute("open", ""); else this.removeAttribute("open"); }
  get placeholder() { return this.getAttribute("placeholder") || ""; }
  set placeholder(text) { this.setAttribute("placeholder", String(text)); }
  get title() { return this.getAttribute("title") || ""; }
  set title(text) { this.setAttribute("title", String(text)); }
  get type() { return this.getAttribute("type") || (this.localName === "input" ? "text" : ""); }
  set type(type) { this.setAttribute("type", type); }
  // Nothing is laid out, so nothing has a size or a positioned parent; a
  // hidden element reads as unrendered.
  get offsetWidth() { return 0; }
  get isConnected() { return this.ownerDocument.contains(this); }
  getBoundingClientRect() { return { top: 0, bottom: 0 }; }
  scrollIntoView() {}
  get offsetParent() { return this.hidden ? null : this.parentNode; }

  get value() {
    if (this._value !== null) return this._value;
    if (this.localName === "textarea") return this.textContent;
    return this.getAttribute("value") || "";
  }

  set value(text) { this._value = String(text); }

  getAttribute(name) {
    const found = this._attributes.find((attr) => attr.name === name.toLowerCase());
    return found ? found.value : null;
  }

  hasAttribute(name) { return this.getAttribute(name) !== null; }

  setAttribute(name, value) {
    const key = name.toLowerCase();
    const found = this._attributes.find((attr) => attr.name === key);
    if (found) found.value = String(value);
    else this._attributes.push({ name: key, value: String(value) });
  }

  removeAttribute(name) {
    this._attributes = this._attributes.filter((attr) => attr.name !== name.toLowerCase());
  }

  matches(selector) {
    return parseSelectorList(selector).some((complex) => matchesComplex(this, complex));
  }

  closest(selector) {
    for (let at = this; at && at.nodeType === 1; at = at.parentNode) {
      if (at.matches(selector)) return at;
    }
    return null;
  }

  cloneNode(deep = false) {
    const copy = cloneNode(this.ownerDocument, this);
    if (!deep) copy._detachChildren();
    return copy;
  }

  focus() { this.ownerDocument._focus(this); }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument._focus(null); }
  select() {}
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }

  get innerHTML() { return this.childNodes.map(serialize).join(""); }

  set innerHTML(html) {
    for (const child of this.childNodes) this.ownerDocument._forgetFocusWithin(child);
    this._detachChildren();
    parseInto(this.ownerDocument, this, html);
  }

  get outerHTML() { return serialize(this); }
}

function serialize(node) {
  if (node.nodeType === 3) {
    const parent = node.parentNode;
    return parent && RAW_TEXT.has(parent.localName) && parent.localName !== "textarea" && parent.localName !== "title"
      ? node.nodeValue
      : escapeText(node.nodeValue);
  }
  if (node.nodeType === 8) return "<!--" + node.nodeValue + "-->";
  const attributes = node._attributes.map(({ name, value }) => " " + name + '="' + escapeAttribute(value) + '"').join("");
  if (VOID.has(node.localName)) return "<" + node.localName + attributes + ">";
  return "<" + node.localName + attributes + ">" + node.childNodes.map(serialize).join("") + "</" + node.localName + ">";
}

function cloneNode(document, node) {
  if (node.nodeType === 3) return new Text(document, node.nodeValue);
  if (node.nodeType === 8) return new Comment(document, node.nodeValue);
  const copy = new Element(document, node.localName);
  copy._attributes = node.attributes;
  for (const child of node.childNodes) copy.appendChild(cloneNode(document, child));
  return copy;
}

// ---- Document ---------------------------------------------------------------

export class Event {
  constructor(type, options = {}) {
    this.type = type;
    this.bubbles = !!options.bubbles;
    this.key = options.key;
    this.shiftKey = !!options.shiftKey;
    this.defaultPrevented = false;
    this._stopped = false;
    this.target = null;
    this.currentTarget = null;
  }

  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
}

export class Document extends Node {
  constructor() {
    super(null, 9);
    this.ownerDocument = this;
    this.hidden = false;
    this._active = null;
  }

  get documentElement() { return this.children[0] || null; }
  get body() { return this.querySelector("body"); }
  get head() { return this.querySelector("head"); }
  get activeElement() { return this._active || this.body; }

  get title() {
    const element = this.querySelector("title");
    return element ? element.textContent.trim() : "";
  }

  set title(text) {
    const element = this.querySelector("title");
    if (element) element.textContent = text;
  }

  getElementById(id) { return this.querySelectorAll("[id]").find((element) => element.id === id) || null; }
  createElement(name) { return new Element(this, name); }
  createElementNS(_namespace, name) { return this.createElement(name); }
  createTextNode(text) { return new Text(this, text); }
  importNode(node) { return cloneNode(this, node); }
  queryCommandSupported() { return false; }
  execCommand() { return false; }

  _focus(element) { this._active = element && this.contains(element) ? element : null; }

  _forgetFocusWithin(node) {
    if (this._active && node.contains(this._active)) this._active = null;
  }
}

export function parseDocument(html) {
  const document = new Document();
  parseInto(document, document, html);
  return document;
}

export class DOMParser {
  parseFromString(html) { return parseDocument(html); }
}

// ---- HTML parsing -----------------------------------------------------------

// Parses the markup the service's templates write: well-formed elements,
// void elements, raw-text elements, comments and a doctype. An end tag with
// no open element of its name is ignored; one closing an outer element closes
// whatever is open inside it.
function parseInto(document, root, html) {
  const open = [root];
  const current = () => open[open.length - 1];
  let at = 0;
  while (at < html.length) {
    if (html.startsWith("<!--", at)) {
      const end = html.indexOf("-->", at + 4);
      const stop = end === -1 ? html.length : end;
      current().appendChild(new Comment(document, html.slice(at + 4, stop)));
      at = stop + 3;
      continue;
    }
    if (html.startsWith("<!", at)) {
      at = html.indexOf(">", at) + 1 || html.length;
      continue;
    }
    if (html.startsWith("</", at)) {
      const end = html.indexOf(">", at);
      const name = html.slice(at + 2, end).trim().toLowerCase();
      const index = open.findLastIndex((node, depth) => depth > 0 && node.localName === name);
      if (index > 0) open.length = index;
      at = end + 1;
      continue;
    }
    if (html[at] === "<" && /[a-zA-Z]/.test(html[at + 1] || "")) {
      const tag = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(at));
      const element = new Element(document, tag[1]);
      at += tag[0].length;
      const attribute = /\s*([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
      for (;;) {
        const rest = /\s*(\/?>)/y;
        rest.lastIndex = at;
        const closing = rest.exec(html);
        if (closing) {
          at = rest.lastIndex;
          break;
        }
        attribute.lastIndex = at;
        const found = attribute.exec(html);
        if (!found) throw new Error("unparsable tag near " + JSON.stringify(html.slice(at, at + 40)));
        at = attribute.lastIndex;
        const value = found[2] ?? found[3] ?? found[4] ?? "";
        if (!element.hasAttribute(found[1])) element.setAttribute(found[1], decodeEntities(value));
      }
      current().appendChild(element);
      if (VOID.has(element.localName) || html[at - 2] === "/") continue;
      if (RAW_TEXT.has(element.localName)) {
        const end = html.toLowerCase().indexOf("</" + element.localName, at);
        const stop = end === -1 ? html.length : end;
        const text = html.slice(at, stop);
        if (text) element.appendChild(new Text(document, element.localName === "script" || element.localName === "style" ? text : decodeEntities(text)));
        at = html.indexOf(">", stop) + 1 || html.length;
        continue;
      }
      open.push(element);
      continue;
    }
    const next = html.indexOf("<", at + 1);
    const stop = next === -1 ? html.length : next;
    current().appendChild(new Text(document, decodeEntities(html.slice(at, stop))));
    at = stop;
  }
}

// ---- Selectors --------------------------------------------------------------

// Selector lists of compound selectors joined by descendant combinators. A
// compound takes a type, `#id`, `.class`, `[name]`, `[name="value"]` and
// `:not(compound)`, which is what the script asks for.
function parseSelectorList(text) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") { i++; continue; }
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => parseComplex(part.trim()));
}

function parseComplex(text) {
  const compounds = [];
  let at = 0;
  while (at < text.length) {
    while (/\s/.test(text[at] || "")) at++;
    if (at >= text.length) break;
    const [compound, next] = parseCompound(text, at);
    compounds.push(compound);
    at = next;
  }
  if (!compounds.length) throw new Error("empty selector");
  return compounds;
}

// Reads one escape at a backslash: up to six hex digits and one following
// space name a code point; any other character stands for itself.
function readEscape(text, at) {
  const hex = /[0-9a-fA-F]{1,6} ?/y;
  hex.lastIndex = at + 1;
  const found = hex.exec(text);
  if (found) return [String.fromCodePoint(parseInt(found[0], 16)), hex.lastIndex];
  return [text[at + 1], at + 2];
}

function readIdentifier(text, at) {
  let name = "";
  let ch;
  while (at < text.length) {
    if (text[at] === "\\") { [ch, at] = readEscape(text, at); name += ch; continue; }
    if (!/[A-Za-z0-9_\u0080-\uffff-]/.test(text[at])) break;
    name += text[at++];
  }
  return [name, at];
}

function parseCompound(text, at) {
  const tests = [];
  let read;
  while (at < text.length && !/\s/.test(text[at])) {
    const ch = text[at];
    if (ch === "#" || ch === ".") {
      [read, at] = readIdentifier(text, at + 1);
      const name = read;
      tests.push(ch === "#" ? (el) => el.id === name : (el) => el.classList.contains(name));
    } else if (ch === "[") {
      [read, at] = readIdentifier(text, at + 1);
      const name = read.toLowerCase();
      if (text[at] === "=") {
        const q = text[at + 1];
        let value = "";
        at += 2;
        let ch;
        while (text[at] !== q) {
          if (text[at] === "\\") { [ch, at] = readEscape(text, at); value += ch; continue; }
          value += text[at++];
        }
        at += 2;
        tests.push((el) => el.getAttribute(name) === value);
      } else {
        at++;
        tests.push((el) => el.hasAttribute(name));
      }
    } else if (text.startsWith(":not(", at)) {
      const [inner, next] = parseCompound(text, at + 5);
      if (text[next] !== ")") throw new Error("unclosed :not in " + text);
      at = next + 1;
      tests.push((el) => !inner(el));
    } else if (ch === ")") {
      break;
    } else if (/[A-Za-z*]/.test(ch)) {
      if (ch === "*") { at++; continue; }
      [read, at] = readIdentifier(text, at);
      const name = read.toLowerCase();
      tests.push((el) => el.localName === name);
    } else {
      throw new Error("unsupported selector " + JSON.stringify(text));
    }
  }
  return [(el) => tests.every((test) => test(el)), at];
}

function matchesComplex(element, compounds) {
  if (!compounds[compounds.length - 1](element)) return false;
  let index = compounds.length - 2;
  for (let at = element.parentNode; index >= 0 && at && at.nodeType === 1; at = at.parentNode) {
    if (compounds[index](at)) index--;
  }
  return index < 0;
}

// CSS.escape as the specification defines it, for the selectors the script
// builds from attribute values.
export function cssEscape(value) {
  const text = String(value);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = ch.charCodeAt(0);
    if (code === 0) out += "\ufffd";
    else if ((code >= 1 && code <= 0x1f) || code === 0x7f || (/[0-9]/.test(ch) && (i === 0 || (i === 1 && text[0] === "-")))) {
      out += "\\" + code.toString(16) + " ";
    } else if (i === 0 && ch === "-" && text.length === 1) out += "\\-";
    else if (code >= 0x80 || /[A-Za-z0-9_-]/.test(ch)) out += ch;
    else out += "\\" + ch;
  }
  return out;
}
