// Keep the local-first browser OCR truly same-origin. Assets come only from
// npm lockfile-pinned Tesseract packages, not a runtime third-party CDN.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const dest=path.resolve('dist/ocr-latin-v7');
fs.mkdirSync(dest,{recursive:true});
const tesseractDir=path.dirname(require.resolve('tesseract.js/package.json'));
const coreDir=path.dirname(require.resolve('tesseract.js-core/package.json'));
const langDir=path.dirname(require.resolve('@tesseract.js-data/eng/package.json'));
const copy=(from,name)=>fs.copyFileSync(from,path.join(dest,name));
copy(path.join(tesseractDir,'dist/worker.min.js'),'worker.min.js');
copy(path.join(tesseractDir,'LICENSE.md'),'tesseract-LICENSE.md');
copy(path.join(coreDir,'LICENSE'),'core-LICENSE');
for(const flavor of ['','-simd','-relaxedsimd']){
 const base='tesseract-core'+flavor+'-lstm';
 for(const ext of ['.wasm.js','.wasm'])copy(path.join(coreDir,base+ext),base+ext);
}
copy(path.join(langDir,'4.0.0_best_int/eng.traineddata.gz'),'eng.traineddata.gz');
copy(path.join(langDir,'README.md'),'language-README.md');
console.log('Same-origin pinned Latin OCR assets ready');
