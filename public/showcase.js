'use strict';

if (!shouldEmbed(window)) initOverview();

function initOverview() {
  // These measurements come from the DOM in the guest browser.
  const inspect = document.getElementById('inspect');
  const label = document.getElementById('dimensions');
  const headline = document.getElementById('headline');
  const description = document.getElementById('description');
  let selected;

  // The same page is available without the WebAssembly host as a fallback.
  if (!isRechrom(navigator)) {
    headline.querySelector('.preface').textContent = 'Meet';
    document.getElementById('detail').textContent = 'A modular engine for browsers and apps.';
  }

  function measure(element) {
    if (selected) selected.classList.remove('selected');
    selected = element;
    selected.classList.add('selected');
    const rect = element.getBoundingClientRect();
    label.textContent = element.getAttribute('data-box') + '   ' +
      Math.round(rect.width) + ' × ' + Math.round(rect.height) + ' px';
    label.hidden = false;
    const left = Math.min(rect.left, window.innerWidth - label.offsetWidth - 8);
    label.style.left = Math.round(left + window.scrollX) + 'px';
    const top = element === description ? rect.bottom + 6 : rect.top - label.offsetHeight - 6;
    label.style.top = Math.round(top + window.scrollY) + 'px';
  }

  function toggle(active) {
    document.body.classList.toggle('inspecting', active);
    inspect.setAttribute('aria-pressed', String(active));
    inspect.querySelector('span').textContent = active ? 'Exit inspector' : 'Inspect layout';
    if (active) measure(headline);
    else {
      if (selected) selected.classList.remove('selected');
      selected = null;
      label.hidden = true;
    }
  }

  inspect.addEventListener('click', () => toggle(!selected));
  for (const box of document.querySelectorAll('[data-box]')) {
    const select = () => { if (selected && box !== selected) measure(box); };
    box.addEventListener('mouseenter', select);
    if (box !== inspect) box.addEventListener('click', select);
  }
  window.addEventListener('resize', () => { if (selected) measure(selected); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && selected) toggle(false);
  });

  function scrollToSection(id) {
    const section = document.getElementById(id);
    const margin = Math.max(0, (window.innerHeight - section.offsetHeight) / 2);
    const top = Math.max(0, section.getBoundingClientRect().top + window.scrollY - margin);
    window.scrollTo(0, Math.round(top));
  }
  document.getElementById('explore').addEventListener('click', () => scrollToSection('builder'));
  document.getElementById('return').addEventListener('click', () => scrollToSection('top'));
  const example = document.getElementById('example');
  // Illustrate the visual role of each module on a single, local example.
  for (const button of document.querySelectorAll('[data-part]')) {
    button.addEventListener('click', () => {
      finishAssembly();
      const active = button.getAttribute('aria-pressed') === 'true';
      button.setAttribute('aria-pressed', String(!active));
      example.classList.toggle('no-' + button.getAttribute('data-part'), active);
    });
  }
  function choose(attribute, update) {
    const buttons = document.querySelectorAll('[' + attribute + ']');
    for (const button of buttons) button.addEventListener('click', () => {
      for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
      update(button.getAttribute(attribute));
    });
  }
  const devices = {web:'Web browsers', desktop:'Windows · macOS · Linux',mobile:'iOS · Android',tablet:'iPadOS · Android'};
  choose('data-device', id => {
    document.getElementById('target').textContent = devices[id];
  });
  const mutate = document.getElementById('mutate');
  mutate.addEventListener('click', () => {
    const changed = mutate.getAttribute('aria-pressed') !== 'true';
    mutate.setAttribute('aria-pressed', String(changed));
    mutate.querySelector('span').textContent = changed ? 'Restore layout' : 'Change layout';
    document.getElementById('before').hidden = changed;
    document.getElementById('after').hidden = !changed;
  });
  for (const button of document.querySelectorAll('[data-go]')) {
    button.addEventListener('click', () => scrollToSection(button.getAttribute('data-go')));
  }
  const switches = document.querySelectorAll('[data-part]');
  let assembly = [];
  function finishAssembly() {
    for (const timer of assembly) clearTimeout(timer);
    assembly = [];
  }
  function enablePart(button,enabled) {
    button.setAttribute('aria-pressed',String(enabled));
    example.classList.toggle('no-' + button.getAttribute('data-part'),!enabled);
  }
  document.getElementById('assemble').addEventListener('click', () => {
    finishAssembly();
    for (let i=0;i<switches.length;i++) {
      enablePart(switches[i],i === 0);
      if (i) assembly.push(setTimeout(() => enablePart(switches[i],true), i*490));
    }
  });
  // One sample document drives the inspector, extraction, tests and agent example.
  const byId = id => document.getElementById(id);
  const sample = byId('module');
  const saveButton = byId('save');
  const modules = [
    {name:'QuickJS', input:'Script', output:'DOM'},
    {name:'LayoutNG', input:'DOM', output:'Layout'},
    {name:'Raster', input:'Paint', output:'Tiles'}
  ];
  let index = 1;
  let picked = 'title';

  function text(id) { return byId(id).textContent.trim(); }
  function pressed(node) { return node.getAttribute('aria-pressed') === 'true'; }
  function setPressed(node, state) { node.setAttribute('aria-pressed', String(state)); }
  function on(id, run) { byId(id).addEventListener('click', run); }

  function scrape() {
    const data = {};
    for (const field of document.querySelectorAll('[data-field]')) {
      const key = field.getAttribute('data-field');
      if (pressed(field)) data[key] = text(key);
    }
    return data;
  }
  function snapshot() {
    const heading = sample.querySelector('h3');
    const action = sample.querySelector('button');
    return [
      {role: 'heading', name: heading.textContent.trim()},
      {role: 'img', name: byId('map').getAttribute('alt')},
      {role: 'button', name: action.textContent.trim(), pressed: pressed(action)}
    ];
  }
  function activate(role, name) {
    // Restrict the demonstration to a button in the sample article.
    if (role !== 'button') return false;
    for (const button of sample.querySelectorAll('button')) {
      if (button.textContent.trim() !== name) continue;
      button.click();
      return true;
    }
    return false;
  }
  function runTests() {
    const before = pressed(saveButton);
    const checks = [!!text('title'), !!byId('map').getAttribute('alt')];
    try {
      saveButton.click();
      checks.push(pressed(saveButton) !== before && text('save') === (before ? 'Save' : 'Saved'));
    } finally {
      if (pressed(saveButton) !== before) saveButton.click();
    }
    checks.push(pressed(saveButton) === before);
    return checks;
  }
  window.rechromDemo = {scrape, snapshot, activate, runTests};

  function renderAgent() {
    const nodes = snapshot();
    byId('snapshot').textContent = nodes.map(node => node.role + '  "' + node.name + '"' +
      (node.role === 'button' ? '\n        pressed = ' + node.pressed : '')).join('\n');
    byId('activate').textContent = 'Click “' + nodes[2].name + '” →';
  }
  function updateOutput() {
    byId('tree-map').textContent = byId('map').getAttribute('alt');
    for (const id of ['title','stats','save']) byId('tree-' + id).textContent = text(id);
    byId('json').textContent = JSON.stringify(scrape(), null, 2);
    renderAgent();

  }
  function pickModule(n) {
    index = (n + modules.length) % modules.length;
    const item = modules[index];
    byId('title').textContent = item.name;
    byId('input').textContent = item.input;
    byId('output').textContent = item.output;
    const previousMap = byId('map');
    const nextMap = sample.querySelector('[data-map="' + index + '"]');
    if (previousMap !== nextMap) {
      const style = previousMap.getAttribute('style');
      previousMap.hidden = true;
      previousMap.removeAttribute('id');
      nextMap.id = 'map';
      if (style) nextMap.setAttribute('style', style);
      else nextMap.removeAttribute('style');
      nextMap.hidden = false;
    }
    setPressed(saveButton, !!item.saved);
    saveButton.querySelector('span').textContent = item.saved ? 'Saved' : 'Save';
    updateOutput();
    updateInspector();
    byId('run-tests').click();
  }
  on('save', () => {
    const saved = !pressed(saveButton);
    modules[index].saved = saved;
    setPressed(saveButton, saved);
    saveButton.querySelector('span').textContent = saved ? 'Saved' : 'Save';
    updateOutput();
    updateInspector();
  });
  on('previous', () => pickModule(index - 1));
  on('next', () => pickModule(index + 1));
  choose('data-screen', view => {
    byId('preview').classList.toggle('phone', view === 'mobile');
    updateInspector();
  });
  function updateInspector() {
    for (const node of sample.children) node.classList.toggle('highlight', node.id === picked);
    const node = byId(picked);
    const image = picked === 'map';
    const rect = node.getBoundingClientRect();
    byId('measure').textContent = Math.round(rect.width) + ' × ' + Math.round(rect.height) + ' px';
    byId('property').textContent = image ? 'border-radius' : 'font-size';
    byId('paint-property').textContent = image ? 'opacity' : 'color';
    byId('swatches').hidden = image;
    byId('dim').hidden = !image;
    const property = image ? 'borderTopLeftRadius' : 'fontSize';
    const fallback = {title:28, stats:16, save:15, map:10};
    const actual = parseFloat(node.style[image ? 'borderRadius':'fontSize'] || getComputedStyle(node)[property]);
    byId('value').textContent = Math.round(Number.isFinite(actual) ? actual : fallback[picked]) + 'px';
  }
  choose('data-node', id => { picked = id; updateInspector(); });
  function resizeNode(step) {
    const node = byId(picked);
    const image = picked === 'map';
    const value = Math.max(image ? 0 : 12, Math.min(picked === 'title' || image ? 38 : 20, parseInt(text('value')) + step));
    node.style[image ? 'borderRadius' : 'fontSize'] = value + 'px';
    updateInspector();
  }
  on('smaller', () => resizeNode(-2));
  on('larger', () => resizeNode(2));
  for (const swatch of document.querySelectorAll('[data-color]')) {
    const color = swatch.getAttribute('data-color');
    swatch.style.backgroundColor = color;
    swatch.addEventListener('click', () => { byId(picked).style.color = color; });
  }
  on('dim', () => {
    setPressed(byId('dim'), !pressed(byId('dim')));
    byId('map').style.opacity = pressed(byId('dim')) ? '0.55' : '1';
  });
  on('reset', () => {
    for (const item of sample.children) item.removeAttribute('style');
    setPressed(byId('dim'), false);
    updateInspector();
  });
  window.addEventListener('resize', updateInspector);
  window.addEventListener('load', updateInspector);
  for (const field of document.querySelectorAll('[data-field]')) {
    field.addEventListener('click', () => {
      setPressed(field, !pressed(field));
      byId('json').textContent = JSON.stringify(scrape(), null, 2);
      byId('extract').textContent = 'Extract data →';
    });
  }
  on('extract', () => {
    byId('json').textContent = JSON.stringify(scrape(), null, 2);
    byId('extract').textContent = 'Read ' + Object.keys(scrape()).length + ' fields · Run again';
  });
  on('activate', () => {
    const action = snapshot()[2];
    activate(action.role, action.name);
  });
  on('run-tests', () => {
    const checks = runTests();
    byId('test-score').textContent = 'Checking…';
    let i = 0;
    for (const line of document.querySelectorAll('.result-line')) {
      const ok = checks[i++];
      line.className = 'result-line ' + (ok ? 'pass' : 'fail');
      line.querySelector('i').textContent = ok ? '✓' : '×';
      line.querySelector('b').textContent = ok ? 'Pass' : 'Fail';
    }
    setTimeout(() => { byId('test-score').textContent = checks.filter(Boolean).length + '/4 passed'; }, 320);
  });

  updateOutput();
  updateInspector();
  byId('run-tests').click();
}
