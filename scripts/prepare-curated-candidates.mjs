// Re-download the already reviewed manifest only; do not auto-promote search results.
import fs from 'node:fs/promises';
import sharp from 'sharp';
const manifest=JSON.parse(await fs.readFile('lib/gallery-candidates.json','utf8'));
for(const photos of Object.values(manifest))for(const photo of photos){
 if(await fs.access('public'+photo.thumb).then(()=>true,()=>false))continue;
 const response=await fetch(photo.src,{signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw new Error(`Could not restore ${photo.source}`);
 await fs.writeFile('public'+photo.thumb,await sharp(Buffer.from(await response.arrayBuffer())).resize({width:1920,withoutEnlargement:true}).webp({quality:86}).toBuffer());
}
