import React, { useEffect, useRef } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import { COLORS } from '../constants';
import { useTranslation } from '../i18n';
import { decodeDeckQrPixels } from '../utils/deckQr';
type Props = { onRead: (data:string)=>void; onError:()=>void };

// Native reuses the camera permission and QR decoder already built in to Expo.
// Web deliberately avoids the Expo web decoder's external CDN worker.
function NativeQr({onRead,onError}: Props) {
  const { CameraView, useCameraPermissions } = require('expo-camera') as unknown as typeof import('expo-camera');
  const {t}=useTranslation();
  const [permission, requestPermission]=useCameraPermissions();
  if (!permission?.granted) {
    return <TouchableOpacity testID="deck-qr-camera-permission" onPress={async()=>{try{if(!(await requestPermission()).granted)onError();}catch{onError();}}}>
      <Text style={{color:COLORS.text,padding:12}}>{t('deck_qr_permission')}</Text>
    </TouchableOpacity>;
  }
  return <CameraView style={{height:210,width:'100%'}} facing="back"
    barcodeScannerSettings={{barcodeTypes:['qr']}}
    onMountError={onError} onBarcodeScanned={event=>onRead(event.data)} />;
}
function WebQr({onRead,onError}: Props) {
  const ref=useRef<HTMLVideoElement>(null);
  const callbacks=useRef({onRead,onError});callbacks.current={onRead,onError};
  useEffect(()=>{
    let disposed=false, stream:MediaStream|undefined, timer:ReturnType<typeof setInterval>|undefined;
    const video=ref.current!, canvas=document.createElement('canvas'), ctx=canvas.getContext('2d',{willReadFrequently:true});
    if (!ctx || !navigator.mediaDevices?.getUserMedia) {callbacks.current.onError(); return;}
    navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false}).then(async acquired=>{
      if(disposed){acquired.getTracks().forEach(t=>t.stop());return;}
      stream=acquired;video.srcObject=acquired; await video.play();
      if(disposed)return;
      timer=setInterval(()=>{
        if(!video.videoWidth||!video.videoHeight)return;
        const scale=Math.min(1,1000/Math.max(video.videoWidth,video.videoHeight));
        canvas.width=Math.floor(video.videoWidth*scale);canvas.height=Math.floor(video.videoHeight*scale);
        try{ctx.drawImage(video,0,0,canvas.width,canvas.height);const data=ctx.getImageData(0,0,canvas.width,canvas.height);
          const text=decodeDeckQrPixels(data.data,data.width,data.height); if(text){clearInterval(timer);callbacks.current.onRead(text);}
        }catch{clearInterval(timer);callbacks.current.onError();}
      },300);
    }).catch(()=>{if(!disposed)callbacks.current.onError();});
    return()=>{disposed=true;clearInterval(timer);stream?.getTracks().forEach(t=>t.stop());video.srcObject=null;};
  },[]);
  return <video ref={ref} playsInline muted autoPlay style={{width:'100%',height:210,objectFit:'contain',background:'black'}} data-testid="deck-qr-camera-video"/>;
}
export default function DeckQrCamera(props:Props) {
  return <View testID="deck-qr-camera">{Platform.OS==='web'?<WebQr {...props}/>:<NativeQr {...props}/>}</View>;
}
