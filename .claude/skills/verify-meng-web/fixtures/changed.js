// A page whose text changes between visits under the same page key: the part after # picks the version. `#tweaked` keeps every looked-up place with
// small edits around it. `#rewritten` removes the first sentence and the last paragraph, while "resilient" still stands in the second paragraph.
const version = location.hash.slice(1);
const first = {
  tweaked: 'The  harbour town was <b id="word">resilient</b>\nafter each storm, and the fishermen mended their nets before sunrise.',
  rewritten: 'The harbour town rebuilt itself quickly after every storm.',
}[version] ?? 'The harbour town was <b id="word">resilient</b> after every storm, and the fishermen mended their nets before dawn.';
const third = version === 'rewritten'
  ? 'At midday the birds came back to an empty square.'
  : 'By noon the <b id="from">gulls</b> had returned, and the market smelled of salt and <b id="to">bread</b>.';
document.getElementById('app').innerHTML = `<h1>A quiet harbour</h1><p id="first">${first}</p>`
  + '<p id="second">Visitors called the people resilient too, though they only shrugged and went back to work.</p>'
  + `<p id="third">${third}</p>`;
