import { bodyModel, projectPose, pairGeometry, surfaceFit } from './postures.js';
// Deterministic nonsexual spatial coordinates. No model calls or random draws.
function inches(s) {
    const m = String(s).trim().match(/^(?:(\d+)\s*ft(?:\s*(\d+)\s*in)?|(\d+)\s*in)$/i);
    return m ? Number(m[1] || 0)*12 + Number(m[2] || m[3] || 0) : null;
}

export function standingRecord(body, form) {
    const height = String(body).match(/(\d+\s*ft(?:\s*\d+\s*in)?|\d+\s*in)\s+(?:tall(?:\s+at\s+(?:the\s+)?shoulders?)?|at\s+(?:the\s+)?shoulders?)/i);
    if (!height || !['anthro','feral'].includes(form)) return null;
    const h = inches(height[1]);
    if (!(h > 0)) return null;
    const result = {form, [form==='anthro'?'crown':'shoulders']:h};
    // Accept both established natural-language labels, stopping at the next field.
    const part = body.match(/standing (?:heights from floor|landmarks):\s*([^);|\r\n]*)/i)?.[1];
    if (!part) return result;
    for (const label of ['eyes','shoulders','shoulders/back','chest','navel','knees','elbow','wrist']) {
        const m = part.match(new RegExp('(?:^|,\\s*)'+label+'\\s*(?::\\s*|=\\s*|\\s+)(\\d+\\s*ft(?:\\s*\\d+\\s*in)?|\\d+\\s*in)(?=\\s*(?:,|$))','i'));
        const v = m ? inches(m[1]) : null;
        const key = label === 'shoulders/back' ? 'shoulders' : label;
        if (v !== null && v >= 0 && v <= h && !(key in result)) result[key]=v;
    }
    return result;
}

function formatPoints(r) {
    return Object.entries(r).filter(([,v])=>Number.isFinite(v)).map(([k,v])=>k+'='+v).join(', ');
}

export function alignment(y, target) {
    if (!Number.isFinite(y)) return 'unknown';
    const entries = Object.entries(target).filter(([k,v])=>k!=='support' && Number.isFinite(v)).sort((a,b)=>a[1]-b[1]);
    if (!entries.length) return 'unknown';
    const exact = entries.filter(([,v])=>v===y);
    if (exact.length) return 'level with '+exact.map(([k])=>k).join('/');
    const low = entries.filter(([,v])=>v<y).at(-1);
    const high = entries.find(([,v])=>v>y);
    if (low&&high) return (y-low[1])+' in above '+low[0]+', '+(high[1]-y)+' in below '+high[0];
    if (low) return (y-low[1])+' in above '+low[0];
    return (high[1]-y)+' in below '+high[0];
}

export function augmentStandingRow(line, config) {
    // Rows that carry a body. A cast can name its own row prefixes with geometry.rowPattern.
    const rowRe = config?.rowPattern ? new RegExp(config.rowPattern) : /^(?:Requested \d+ \(|Student \d+:|Faculty \d+:)/;
    if (![1,2].includes(config?.version) || !rowRe.test(line)) return line;
    const m = line.match(/(?:^|\s\|\s)(Anthro|Feral):\s*([^|]*)/i);
    if (!m) return line;
    const record = standingRecord(m[2],m[1].toLowerCase());
    if (!record) return line;
    const player=config.playerStanding;
    const comparison=player&&Number.isFinite(player.eyes)?'; standing player eyes: '+alignment(player.eyes,record):'';
    const crown=player&&Number.isFinite(player.crown)&&Number.isFinite(record.crown)?'; standing height difference NPC minus player='+ (record.crown-player.crown)+' in':'';
    if(config.version===2){
        const model=bodyModel(record,m[2]);
        const standing=projectPose(model,{posture:'standing',support:0});
        const choices=model.form==='anthro'?['seated','kneeling','crouched','bent','reclined','prone','side']:['haunches','crouched','prone','side','curled'];
        const poses=choices.map(posture=>{
            const p=projectPose(model,{posture,support:0});
            return posture+' eyes='+ (p?.landmarks.eyes??'?')+', footprint='+ (p?.envelope?p.envelope.width+'x'+p.envelope.depth:'?');
        });
        // Compact output retains recorded body measurements once in the body
        // field. Only derived landmark values and comparisons are repeated here.
        const compact=config.compactStanding===true;
        const points=compact?Object.fromEntries(Object.entries(standing.landmarks).filter(([k])=>!(k in record))):standing.landmarks;
        return line+' | Standing geometry (in): '+(compact?'recorded landmarks in body; derived: ':'')+(formatPoints(points)||'none')+
            (compact?'':'; width='+(model.width??'?'))+'; trunk depth='+(model.depth??'?')+(model.depthEstimated?' (estimated)':'')+
            (!compact&&model.form==='feral'?'; body length='+(model.length??'?'):'')+
            '; estimated landmarks: '+(model.estimated.join(', ')||'none')+
            (Number.isFinite(player?.eyes)?'; standing player eyes: '+alignment(player.eyes,standing.landmarks):'')+
            (Number.isFinite(player?.crown)?'; standing player crown: '+alignment(player.crown,standing.landmarks):'')+
            (Number.isFinite(player?.eyes)&&Number.isFinite(standing.landmarks.eyes)?'; standing NPC eyes minus player eyes='+Math.round((standing.landmarks.eyes-player.eyes)*10)/10+' in':'')+crown+
            ' | Posture estimates (in above own support; width x fore-aft extent; add support elevation): '+poses.join('; ');
    }
    return line+' | Standing geometry (in): '+formatPoints(record)+comparison+crown;
}

export function liveRecord(pose, staticRecord) {
    if (!pose || !Number.isFinite(pose.support)) return {};
    if (pose.posture==='standing' && staticRecord) {
        return Object.fromEntries(Object.entries(staticRecord).filter(([,v])=>Number.isFinite(v)).map(([k,v])=>[k,v+pose.support]));
    }
    // Non-standing coordinates are already measured from the room datum.
    // A missing measurement is not estimated from body mass or a posture label.
    return Object.fromEntries(['crown','eyes','shoulders','chest','navel','knees','elbow','wrist'].filter(k=>Number.isFinite(pose[k])&&pose[k]>=pose.support).map(k=>[k,pose[k]]));
}

function parsePose(line) {
    const m=line.match(/^Geometry:\s*([^;]+);\s*(.*)$/);
    if(!m)return null;
    const name=m[1].trim(), pose={};
    for(const part of m[2].split(';')){
        const kv=part.trim().match(/^([a-z]+)=(.+)$/i);
        if(!kv)continue;
        const [,key,value]=kv;
        if(['posture','surface','room'].includes(key))pose[key]=value.trim();
        else if(['support','crown','eyes','shoulders','chest','navel','knees','elbow','wrist','hip','x','y','heading','tilt','head'].includes(key)&&/^-?\d+(?:\.\d+)?$/.test(value))pose[key]=Number(value);
    }
    return {name,pose};
}

// The reply being replaced may still be in ctx().chat when macros expand.
 // In a single-narrator chat, its input is the history through the latest user turn.
 // Preserve the selected reply for explicit continuation, never scan alternate swipes.
export function generationHistory(chat, type) {
    const history=Array.isArray(chat)?chat:[];
    if(!['regenerate','swipe'].includes(type))return history;
    for(let i=history.length-1;i>=0;i--){
        if(history[i]?.is_user&&!history[i]?.is_system)return history.slice(0,i+1);
    }
    // Replacing an opening assistant message without any player input.
    return [];
}
// Resolve a shortened state name only if it uniquely identifies a known profile.
export function resolveProfileName(name, profiles) {
    const normalize = x => String(x).trim().replace(/\s+/g,' ').toLowerCase();
    const target=normalize(name);
    if (!target) return null;
    if (profiles.has(name)) return name;
    const exact=[...profiles.keys()].filter(k=>normalize(k)===target);
    if(exact.length===1)return exact[0];
    if(exact.length>1)return null;
    const prefix=[...profiles.keys()].filter(k=>normalize(k).startsWith(target+' '));
    return prefix.length===1?prefix[0]:null;
}
export function geometryContext(chat, playerName, config, {type}={}) {
    chat=generationHistory(chat,type);
    if(![1,2].includes(config?.version))return '';
    const messages=(chat||[]).filter(m=>!m?.is_user&&!m?.is_system&&typeof m?.mes==='string');
    const state=messages.at(-1)?.mes.match(/<state>\s*([\s\S]*?)<\/state>\s*$/i)?.[1];
    if(!state)return '';
    const profiles=new Map();
    for(const msg of messages)for(const match of msg.mes.matchAll(/<npc>\s*([\s\S]*?)<\/npc>/gi)){
        const name=match[1].match(/^Name:\s*(.+)$/m)?.[1]?.trim();
        const body=match[1].match(/^Body:\s*(.+)$/m)?.[1];
        const form=body?.match(/^(anthro|feral)\b/i)?.[1]?.toLowerCase();
        if(name&&form){
            const r=standingRecord(body,form);
            if(r)profiles.set(name,config.version===2?bodyModel(r,body):r);
        }
    }
    profiles.set(playerName,config.version===2?bodyModel(config.playerStanding||{},'',config):config.playerStanding||{});
    const current=new Map();
    for(const line of state.split('\n')){
        const rec=parsePose(line);
        if(rec)current.set(rec.name,rec.pose);
    }
    if(!current.size)return '';
    if(config.version===2){
        const surfaces=new Map();
        for(const line of state.split('\n')){
            const m=line.match(/^Surface:\s*([^;]+);\s*(.*)$/);
            if(!m)continue;
            const surface={};
            for(const kv of m[2].split(';')){
                const pair=kv.trim().match(/^([a-z]+)=(.+)$/);
                if(!pair)continue;
                const [,k,v]=pair;
                if(k==='room')surface.room=v.trim();
                else if(['height','width','depth','x','y','clearance'].includes(k)&&/^-?\d+(?:\.\d+)?$/.test(v))surface[k]=Number(v);
            }
            surfaces.set(m[1].trim(),surface);
        }
        const resolved=[...current].map(([name,pose])=>{
            const surface=surfaces.get(pose.surface);
            const support=surface&&Number.isFinite(surface.height)?surface.height:pose.support;
            const room=surface?.room||pose.room;
            const effective={...pose,support,room};
            const profileName=resolveProfileName(name,profiles);
            return {name,pose:effective,surface,projected:projectPose(profileName===null?undefined:profiles.get(profileName),effective)};
        });
        const out=['[GEOMETRY: previous completed state, inches. Non-standing poses and unrecorded dimensions are model estimates, not exact anatomy. Valid until movement changes posture, support or location. Same-room coordinates only.]'];
        for(const r of resolved){
            const p=r.projected;
            if(!p){out.push(r.name+': geometry unknown (missing body, posture or support)');continue;}
            out.push(r.name+': '+r.pose.posture+'; surface='+ (r.pose.surface||'?')+'; support='+r.pose.support+'; '+formatPoints(p.landmarks)+
                (p.approx?' (includes estimates)':'')+'; footprint width x depth='+(p.envelope?p.envelope.width+' x '+p.envelope.depth:'?')+
                '; reach upper bound='+p.reachUpperBound+'; step estimate='+p.stepEstimate+
                (r.surface?'; surface fit: '+surfaceFit(p,r.surface):'')+
                (Number.isFinite(r.surface?.clearance)&&Number.isFinite(p.top)?'; vertical clearance remaining='+Math.round((r.surface.clearance+r.pose.support-p.top)*10)/10:''));
        }
        for(let i=0;i<resolved.length;i++)for(let j=i+1;j<resolved.length;j++){
            const a=resolved[i],b=resolved[j];
            if(!a.pose.room||a.pose.room!==b.pose.room||!a.projected||!b.projected)continue;
            const pair=pairGeometry(a.projected,b.projected);
            const lines=[];
            if(Number.isFinite(pair.eyeDifference)){
                lines.push('eye difference '+a.name+' minus '+b.name+'='+pair.eyeDifference+' in');
                lines.push(a.name+' eyes: '+alignment(a.projected.landmarks.eyes,b.projected.landmarks));
                lines.push(b.name+' eyes: '+alignment(b.projected.landmarks.eyes,a.projected.landmarks));
            }
            if(Number.isFinite(a.projected.landmarks.crown))lines.push(a.name+' crown: '+alignment(a.projected.landmarks.crown,b.projected.landmarks));
            if(Number.isFinite(b.projected.landmarks.crown))lines.push(b.name+' crown: '+alignment(b.projected.landmarks.crown,a.projected.landmarks));
            if([a.pose.x,a.pose.y,b.pose.x,b.pose.y].every(Number.isFinite)){
                const distance=Math.hypot(a.pose.x-b.pose.x,a.pose.y-b.pose.y);
                lines.push('horizontal center distance='+Math.round(distance*10)/10+' in');
            }
            if(Number.isFinite(pair.envelopeGap))lines.push('horizontal envelope gap='+pair.envelopeGap+' in'+(pair.envelopesOverlap?' (overlap of bounding boxes, not proof of contact)':''));
            if(lines.length)out.push(a.name+' / '+b.name+': '+lines.join('; '));
        }
        return out.join('\n');
    }
    const resolved=[...current].map(([name,pose])=>({name,pose,points:liveRecord(pose,profiles.get(name))}));
    const out=['[GEOMETRY: previous completed state; inches above the same room floor. Applies only until an action changes posture/support/location. Unknown values are not estimates.]'];
    for(const r of resolved)out.push(r.name+': '+(r.pose.posture||'unknown')+'; support='+ (r.pose.support??'?')+'; '+(formatPoints(r.points)||'live landmarks unknown'));
    const p=resolved.find(r=>r.name===playerName);
    if(p&&Number.isFinite(p.points.eyes))for(const r of resolved)if(r!==p)out.push(playerName+' eyes relative to '+r.name+': '+alignment(p.points.eyes,r.points));
    return out.join('\n');
}
