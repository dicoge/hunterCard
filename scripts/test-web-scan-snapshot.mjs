import assert from 'node:assert/strict';import {takeWebScanSnapshot} from '../src/services/webScanSnapshot.ts';import {validateRecognitionImages} from '../src/services/recognitionImagePolicy.ts';
// Canvas operations and encodings are recorded through the production helper.
// JPEG header + bounded bytes satisfy the real request validation; no network.
const video={videoWidth:1920,videoHeight:2560,frame:1};let next=0,events=[];
function canvas(){const c={id:++next,frame:null,width:0,height:0,getContext(){return{drawImage(source,...args){c.frame=source.frame;events.push(['draw',c.id,source===video?'video':source.id,source.frame,args]);}}},toDataURL(_type,quality){events.push(['encode',c.id,c.frame,quality,c.width,c.height]);return 'data:image/jpeg;base64,'+Buffer.from([255,216,255,224,c.frame,1,2,3,4,5,6,7]).toString('base64')}};return c;}
const photo=takeWebScanSnapshot(video,{crop:{x:350,y:510,width:1100,height:1540},cloudCrop:{x:284,y:448,width:1232,height:1664},quality:.88,maxDimension:1536},canvas);
assert.ok(photo?.uri&&photo.cloudImages);assert.equal(events.filter(e=>e[0]==='encode').length,1,'local scan encodes only its local crop');assert.equal(events.filter(e=>e[0]==='draw'&&e[2]==='video').length,1,'only one live frame read');
video.frame=2;const images=photo.cloudImages();assert.equal(images.length,2);assert.ok(validateRecognitionImages(images).ok);assert.equal(events.filter(e=>e[0]==='draw'&&e[2]==='video').length,1,'cloud retry must not look at a later video frame');
const encodes=events.filter(e=>e[0]==='encode');assert.equal(encodes.length,3);assert.ok(encodes.every(e=>e[2]===1),'both cloud views share frozen original frame');assert.equal(encodes[1][3],.92);assert.equal(encodes[1][5],2048);assert.equal(encodes[2][5],1536);assert.equal(takeWebScanSnapshot({videoWidth:0,videoHeight:0},{},canvas),null);
console.log('PASS frozen whole frame + padded crop, lazy encoded only at explicit retry, validated two-image contract');
