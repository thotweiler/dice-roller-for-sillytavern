// Neutral approximate posture and envelope model. All dimensions are inches.
// Recorded measurements override estimates. Estimates are fixed functions of
// permanent dimensions, not mass or narrator-supplied improvised heights.
const finite = Number.isFinite;
const round = n => Math.round(n*10)/10;
const rad = n => n*Math.PI/180;
const measure = (text,word) => {
    const m=String(text).match(new RegExp('(\\d+)\\s*ft(?:\\s*(\\d+)\\s*in)?\\s+'+word+'\\b|(\\d+)\\s*in\\s+'+word+'\\b','i'));
    return m ? Number(m[1]||0)*12+Number(m[2]||m[3]||0) : undefined;
};
const namedMeasure = (text,label) => {
    const m=String(text).match(new RegExp('(?:^|[,;]\\s*)'+label+'\\s+(\\d+)\\s*ft(?:\\s*(\\d+)\\s*in)?|(?:^|[,;]\\s*)'+label+'\\s+(\\d+)\\s*in','i'));
    return m ? Number(m[1]||0)*12+Number(m[2]||m[3]||0) : undefined;
};
export function bodyModel(record, body='', config={}) {
    if(!record)return null;
    const form=record.form||'anthro';
    const h=form==='feral'?record.shoulders:record.crown;
    if(!(h>0))return null;
    const width=record.width??measure(body,'wide');
    const depth=record.depth??measure(body,'deep')??(form==='feral'?round(h*.55):finite(width)?round(width*.85):undefined);
    const length=record.length??(form==='feral'?measure(body,'long'):undefined);
    const head=record.headLength??(form==='feral'?namedMeasure(body,'head'):undefined)??(form==='feral'?round(h*.3):round(h*.14));
    const arm=record.armLength??namedMeasure(body,'arm')??round(h*(form==='feral'?.5:.4));
    const points={};
    for(const key of ['crown','eyes','shoulders','chest','navel','knees','elbow','wrist','hip'])if(finite(record[key]))points[key]=record[key];
    const estimated=[];
    const set=(k,v)=>{if(!finite(points[k])){points[k]=round(v);estimated.push(k)}};
    if(form==='anthro'){
        set('eyes',h*.93);set('shoulders',h*.82);set('chest',h*.72);set('navel',h*.60);set('hip',h*.50);set('knees',h*.28);
    }else{
        set('hip',h*.94);set('eyes',h+head*.45);set('crown',h+head*.7);set('chest',h*.75);set('elbow',h*.5);set('wrist',h*.25);
    }
    return {form,h,width,depth,length,head,arm,points,estimated,depthEstimated:!finite(record.depth)&&!finite(measure(body,'deep'))};
}
export function projectPose(model, pose) {
    if(!model||!pose||!finite(pose.support)||pose.support<0)return null;
    const {form,h,width,depth,length,head,arm,points:p}=model,s=pose.support;
    const posture=pose.posture;
    let landmarks={}, span, approx=posture!=='standing'||model.estimated.length>0;
    const angle=finite(pose.tilt)?Math.min(90,Math.max(0,pose.tilt)):0;
    const headAngle=finite(pose.head)?Math.min(90,Math.max(-90,pose.head)):0;
    const put=(k,v)=>{if(finite(v))landmarks[k]=round(s+Math.max(0,v))};
    if(posture==='standing'){
        for(const [k,v] of Object.entries(p))put(k,v);
        span=form==='feral'?length:depth;
    }else if(form==='anthro'&&['seated','kneeling','crouched','bent','reclined'].includes(posture)){
        const hip=p.hip;
        const tilt=posture==='reclined'?(finite(pose.tilt)?angle:45):posture==='bent'?(finite(pose.tilt)?angle:45):angle;
        // Pelvis height is relative to the actual seat (seated/reclined)
        // or floor (kneeling/crouched/bent), not the floor beneath a seat.
        const pelvis=posture==='seated'||posture==='reclined'?h*.06:
            posture==='kneeling'?hip-p.knees+h*.04:
            posture==='crouched'?hip*.55:hip;
        put('hip',pelvis);
        for(const k of ['navel','chest','shoulders','eyes','crown'])put(k,pelvis+(p[k]-hip)*Math.cos(rad(tilt)));
        put('knees',posture==='kneeling'?0:posture==='seated'||posture==='reclined'?pelvis:posture==='crouched'?p.knees*.7:p.knees);
        span=finite(depth)?depth+(posture==='seated'||posture==='reclined'?hip-p.knees:0)+(h-hip)*Math.sin(rad(tilt)):undefined;
    }else if(form==='anthro'&&['lying','prone','supine','side','curled'].includes(posture)){
        const thickness=posture==='side'?width:depth;
        if(finite(thickness)){
            put('hip',thickness*.5);put('chest',thickness*.5);put('shoulders',thickness*.5);
            put('eyes',thickness*.5+head*.25*Math.sin(rad(headAngle)));put('crown',thickness*.5+head*.4);
        }
        span=posture==='curled'?h*.65:h;
    }else if(form==='feral'&&['seated','haunches','crouched','lying','prone','supine','side','curled','reclined'].includes(posture)){
        const upright=posture==='seated'||posture==='haunches';
        const crouch=posture==='crouched';
        // Body depth is a separate dimension from total shoulder height.
        const trunk=finite(model.depth)?model.depth:round(h*.55);
        const shoulder=upright?h*.93:crouch?h*.63:posture==='side'&&finite(width)?width*.65:trunk;
        put('shoulders',shoulder);
        put('hip',upright?trunk*.45:crouch?p.hip*.63:shoulder*.9);
        put('chest',upright?p.chest*.93:crouch?p.chest*.63:shoulder*.45);
        put('elbow',upright?p.elbow*.93:crouch?p.elbow*.63:shoulder*.2);
        put('wrist',upright?p.wrist*.93:crouch?p.wrist*.63:shoulder*.1);
        const headRise=finite(pose.head)?head*.45*Math.cos(rad(headAngle))+head*.65*Math.sin(rad(headAngle)):upright||crouch?head*.45:head*.1;
        put('eyes',shoulder+headRise);put('crown',shoulder+headRise+head*.25);
        span=finite(length)?length*(upright?.7:posture==='curled'?.7:1):undefined;
    }else return null;
    // Explicit measured live coordinates override model approximations.
    // A standing record is authoritative, not a new guessed posture height.
    if(posture!=='standing')for(const k of Object.keys(landmarks))if(finite(pose[k])&&pose[k]>=s)landmarks[k]=pose[k];
    const lateral=posture==='side'&&form==='anthro'?depth:width;
    const heading=finite(pose.heading)?pose.heading:undefined;
    const envelope=finite(lateral)&&finite(span)?{width:round(lateral),depth:round(span)}:null;
    const top=Object.keys(landmarks).length?Math.max(...Object.values(landmarks)):undefined;
    // Envelope is conservative, not a collision or articulated reach guarantee.
    let bounds=null;
    if(envelope&&finite(pose.x)&&finite(pose.y)&&finite(heading)){
        const a=rad(heading), dx=(Math.abs(Math.cos(a))*envelope.depth+Math.abs(Math.sin(a))*envelope.width)/2;
        const dy=(Math.abs(Math.sin(a))*envelope.depth+Math.abs(Math.cos(a))*envelope.width)/2;
        bounds={minX:pose.x-dx,maxX:pose.x+dx,minY:pose.y-dy,maxY:pose.y+dy};
    }
    return {landmarks,envelope,bounds,top,approx,reachUpperBound:arm,stepEstimate:round((form==='anthro'?h*.5:h*.65)*.8)};
}
export function pairGeometry(a,b) {
    if(!a||!b)return {};
    const result={};
    if(finite(a.landmarks.eyes)&&finite(b.landmarks.eyes))result.eyeDifference=round(a.landmarks.eyes-b.landmarks.eyes);
    if(a.bounds&&b.bounds){
        const dx=Math.max(0,a.bounds.minX-b.bounds.maxX,b.bounds.minX-a.bounds.maxX);
        const dy=Math.max(0,a.bounds.minY-b.bounds.maxY,b.bounds.minY-a.bounds.maxY);
        result.envelopeGap=round(Math.hypot(dx,dy));
        result.envelopesOverlap=dx===0&&dy===0;
    }
    return result;
}
export function surfaceFit(projected,surface) {
    if(!projected?.envelope||!surface)return 'unknown';
    const {width,depth}=surface;
    if(!finite(width)||!finite(depth))return 'unknown';
    const b=projected.bounds;
    if(b&&finite(surface.x)&&finite(surface.y)){
        return b.minX>=surface.x-depth/2&&b.maxX<=surface.x+depth/2&&b.minY>=surface.y-width/2&&b.maxY<=surface.y+width/2?'within envelope':'extends beyond envelope';
    }
    const e=projected.envelope;
    return (e.width<=width&&e.depth<=depth)||(e.width<=depth&&e.depth<=width)?'possible footprint fit; placement unknown':'footprint exceeds rectangular surface';
}
