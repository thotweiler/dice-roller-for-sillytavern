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
    const part = body.match(/standing heights from floor:\s*([^)]*)/i)?.[1];
    if (!part) return result;
    for (const label of ['eyes','shoulders','shoulders/back','chest','navel','knees','elbow','wrist']) {
        const m = part.match(new RegExp('(?:^|,\\s*)'+label+'\\s+(\\d+\\s*ft(?:\\s*\\d+\\s*in)?|\\d+\\s*in)(?=\\s*(?:,|$))','i'));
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
    if (config?.version!==1 || !/^(?:Requested \d+ \(|Student \d+:|Faculty \d+:)/.test(line)) return line;
    const m = line.match(/(?:^|\s\|\s)(Anthro|Feral):\s*([^|]*)/i);
    if (!m) return line;
    const record = standingRecord(m[2],m[1].toLowerCase());
    if (!record) return line;
    const player=config.playerStanding;
    const comparison=player&&Number.isFinite(player.eyes)?'; standing player eyes: '+alignment(player.eyes,record):'';
    const crown=player&&Number.isFinite(player.crown)&&Number.isFinite(record.crown)?'; standing height difference NPC minus player='+ (record.crown-player.crown)+' in':'';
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
        const kv=part.trim().match(/^([a-z]+)=([a-z-]+|\?|\d+(?:\.\d+)?)$/i);
        if(!kv)continue;
        const [,key,value]=kv;
        if(key==='posture')pose.posture=value;
        else if(['support','crown','eyes','shoulders','chest','navel','knees','elbow','wrist'].includes(key)&&/^\d+(?:\.\d+)?$/.test(value))pose[key]=Number(value);
    }
    return {name,pose};
}

export function geometryContext(chat, playerName, config) {
    if(config?.version!==1)return '';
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
            if(r)profiles.set(name,r);
        }
    }
    profiles.set(playerName,config.playerStanding||{});
    const current=new Map();
    for(const line of state.split('\n')){
        const rec=parsePose(line);
        if(rec)current.set(rec.name,rec.pose);
    }
    if(!current.size)return '';
    const resolved=[...current].map(([name,pose])=>({name,pose,points:liveRecord(pose,profiles.get(name))}));
    const out=['[GEOMETRY: previous completed state; inches above the same room floor. Applies only until an action changes posture/support/location. Unknown values are not estimates.]'];
    for(const r of resolved)out.push(r.name+': '+(r.pose.posture||'unknown')+'; support='+ (r.pose.support??'?')+'; '+(formatPoints(r.points)||'live landmarks unknown'));
    const p=resolved.find(r=>r.name===playerName);
    if(p&&Number.isFinite(p.points.eyes))for(const r of resolved)if(r!==p)out.push(playerName+' eyes relative to '+r.name+': '+alignment(p.points.eyes,r.points));
    return out.join('\n');
}
