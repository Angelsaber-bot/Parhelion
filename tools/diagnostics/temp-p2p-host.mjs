import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const expected = {
  "index-DPBN9mey.js": "ddccc3c8af99562ce860d01b515cf2ab431381e987f1e8190cb73daff585db24",
  "roomPlacement-Cn3B1RKk.js": "1c325ab984b5fa4d59d13c9573953941ce3afee9d9455a89c9a1e5f5cb7ff0ab",
  "index-CKqh_9eT.css": "78084da132d09d1b1ae0be7c1280eb26e4097ee32a7fb2187ce428f8611468a3"
};
const release = '84a7b061bad12052df28882f64be943f928e6b6b';
async function verify(hostname) {
  const origin = 'https://' + hostname + '/arena/';
  for (let n = 0; n < 16; n++) {
    const landing = await fetch(origin + '?verify=' + release + '-' + n, {redirect:'manual',headers:{'Cache-Control':'no-cache'}});
    const html = await landing.text();
    const section = html.match(/<section\b[^>]*\bid=["']pane-battlefield["'][^>]*>([\s\S]*?)<\/section>/i)?.[1] || '';
    const buttonAt = section.indexOf('id="range-confirm"');
    const libraryAt = section.indexOf('class="field-library"');
    if (landing.status === 200 && buttonAt >= 0 && libraryAt > buttonAt &&
        section.slice(buttonAt,libraryAt).includes('进入专用靶场') &&
        section.slice(libraryAt).includes('或在对战地图上练习')) {
      console.log(hostname, 'range button precedes battlefield list; both new labels present; HTTP 200');
      await Promise.all(Object.entries(expected).map(async ([file, digest]) => {
        assert.ok(html.includes('./assets/' + file + '"'), 'HTML asset reference ' + file);
        const response = await fetch(origin + 'assets/' + file, {redirect:'manual'});
        assert.equal(response.status, 200);
        assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), digest);
        console.log(hostname, file, 'HTTP 200 and SHA-256 matches');
      }));
      return;
    }
    if (n < 15) await new Promise(resolve => setTimeout(resolve, 4500));
  }
  throw new Error(hostname + ' did not serve expected firing-range markup');
}
await Promise.all(['parheliongame.xyz', 'parhelion-game.pages.dev'].map(verify));
