/* Injected into the content-script world of a tab. Exposes window.__claudeBridge. */
(() => {
  if (window.__claudeBridge) {
    return;
  }

  function find(target) {
    let el = null;
    try {
      el = document.querySelector(target.css);
    } catch {
      el = null;
    }
    if (!el && target.xpath) {
      el = document.evaluate(
        target.xpath,
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
      ).singleNodeValue;
    }
    if (!el) {
      throw new Error('Element not found. The page may have changed: take a fresh snapshot.');
    }
    return el;
  }

  function center(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  }

  function mouse(el, type, point, extra = {}) {
    const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
    el.dispatchEvent(
      new Ctor(type, {
        bubbles: !['mouseenter', 'mouseleave', 'pointerenter', 'pointerleave'].includes(type),
        cancelable: true,
        composed: true,
        view: window,
        button: 0,
        buttons: type.endsWith('down') ? 1 : 0,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        ...point,
        ...extra,
      })
    );
  }

  function click(el, dbl) {
    const point = center(el);
    mouse(el, 'pointerover', point);
    mouse(el, 'mouseover', point);
    mouse(el, 'pointerdown', point);
    mouse(el, 'mousedown', point);
    if (typeof el.focus === 'function') {
      el.focus({ preventScroll: true });
    }
    mouse(el, 'pointerup', point);
    mouse(el, 'mouseup', point);
    el.click();
    if (dbl) {
      mouse(el, 'mousedown', point, { detail: 2 });
      mouse(el, 'mouseup', point, { detail: 2 });
      el.click();
      mouse(el, 'dblclick', point, { detail: 2 });
    }
  }

  function hover(el) {
    const point = center(el);
    for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
      mouse(el, type, point);
    }
  }

  function nativeSetValue(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function fill(el, value) {
    center(el);
    el.focus({ preventScroll: true });

    if (el instanceof HTMLSelectElement) {
      const option = [...el.options].find((o) => o.value === value || o.text.trim() === value);
      nativeSetValue(el, option ? option.value : value);
      return;
    }

    if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
      const wanted = !['false', '0', 'off', ''].includes(String(value).toLowerCase());
      if (el.checked !== wanted) {
        el.click();
      }
      return;
    }

    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.select();
    } else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } else {
      throw new Error('Element is not fillable');
    }

    const typed = value === '' ? document.execCommand('delete') : document.execCommand('insertText', false, value);
    const current = el.isContentEditable ? el.textContent : el.value;
    if (!typed || current !== value) {
      if (el.isContentEditable) {
        el.textContent = value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
      } else {
        nativeSetValue(el, value);
      }
    }
  }

  function drag(from, to) {
    const dt = new DataTransfer();
    const fire = (type, target) =>
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire('dragstart', from);
    fire('dragenter', to);
    fire('dragover', to);
    fire('drop', to);
    fire('dragend', from);
  }

  function rect(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return {
      x: r.left + window.scrollX,
      y: r.top + window.scrollY,
      width: Math.max(1, r.width),
      height: Math.max(1, r.height),
    };
  }

  function settle() {
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)));
  }

  window.__claudeBridge = {
    async run(cmd) {
      const el = find(cmd.target);
      switch (cmd.action) {
        case 'click':
          click(el, cmd.dblClick);
          break;
        case 'hover':
          hover(el);
          break;
        case 'fill':
          fill(el, cmd.value);
          break;
        case 'drag':
          drag(el, find(cmd.to));
          break;
        case 'rect':
          return rect(el);
        default:
          throw new Error(`Unknown action: ${cmd.action}`);
      }
      await settle();
      return null;
    },
  };
})();
