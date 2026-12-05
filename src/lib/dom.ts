/**
 * Lightweight DOM utility helpers.
 *
 * Provides terse element creation and query shortcuts
 * without pulling in a framework.
 */

/**
 * `html` is only ever one of the fixed icon strings, repeated on every row of
 * a list (play, heart, radio...). Each is parsed once and copied after that,
 * which is far cheaper than parsing it again for each of thousands of rows.
 */
const MAX_PARSED_MARKUP = 256;
const markupTemplates = new Map<string, HTMLTemplateElement>();

function parsedMarkup(html: string): DocumentFragment {
  let template = markupTemplates.get(html);
  if (!template) {
    template = document.createElement("template");
    template.innerHTML = html;
    // Unexpected one-off markup is still shown, just not kept.
    if (markupTemplates.size < MAX_PARSED_MARKUP) markupTemplates.set(html, template);
  }
  return template.content.cloneNode(true) as DocumentFragment;
}

/** Create an element with optional class, attributes, and children. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options?: {
    className?: string;
    attrs?: Record<string, string>;
    text?: string;
    html?: string;
    children?: (HTMLElement | string)[];
    onClick?: (e: Event) => void;
    onKeyDown?: (e: KeyboardEvent) => void;
    onMouseDown?: (e: MouseEvent) => void;
  },
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);

  if (options?.className) {
    element.className = options.className;
  }

  if (options?.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      element.setAttribute(key, value);
    }
  }

  if (options?.text) {
    element.textContent = options.text;
  } else if (options?.html) {
    element.appendChild(parsedMarkup(options.html));
  }

  if (options?.children) {
    for (const child of options.children) {
      if (typeof child === "string") {
        element.appendChild(document.createTextNode(child));
      } else {
        element.appendChild(child);
      }
    }
  }

  if (options?.onClick) {
    element.addEventListener("click", options.onClick);
  }

  if (options?.onKeyDown) {
    element.addEventListener("keydown", (e) => options.onKeyDown!(e as KeyboardEvent));
  }

  if (options?.onMouseDown) {
    element.addEventListener("mousedown", (e) => options.onMouseDown!(e as MouseEvent));
  }

  return element;
}

/** Query a single element, throwing if not found. */
export function qs<T extends HTMLElement = HTMLElement>(
  selector: string,
  parent: ParentNode = document,
): T {
  const element = parent.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Element not found: ${selector}`);
  }
  return element;
}

/** Query all matching elements. */
export function qsa<T extends HTMLElement = HTMLElement>(
  selector: string,
  parent: ParentNode = document,
): T[] {
  return Array.from(parent.querySelectorAll<T>(selector));
}

/*
 * Write-if-changed setters. Playback state arrives about once a second, and
 * most of it repeats what is already shown. Writing the same value again still
 * replaces nodes or queues attribute changes, which restyles and repaints the
 * transparent window and, in floating mode, re-measures every click region.
 */

/** Sets an attribute only when its value differs. */
export function setAttr(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Removes an attribute only when it is present. */
export function removeAttr(element: Element, name: string): void {
  if (element.hasAttribute(name)) element.removeAttribute(name);
}

/** Sets text only when it differs. */
export function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

const shownMarkup = new WeakMap<Element, string>();

/**
 * Sets markup only when it differs from what this function last put there.
 * Only for elements whose markup nothing else writes after creation.
 */
export function setMarkup(element: Element, html: string): void {
  if (shownMarkup.get(element) === html) return;
  shownMarkup.set(element, html);
  element.innerHTML = html;
}

/** Format seconds into mm:ss (or h:mm:ss for tracks an hour or longer). */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
