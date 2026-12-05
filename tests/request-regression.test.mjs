// Neutral regression checks for the request parser and character resolver.
// Run: node --test tests/request-regression.test.mjs
// Optional: CAST_FILE=/path/to/export.json node --test tests/request-regression.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileCast, seededRandom } from '../generator.js';
import { standingRecord, alignment, augmentStandingRow, liveRecord, geometryContext, generationHistory, resolveProfileName } from '../geometry.js';

const list = items => ({type:'list',items});
const range = (from,to) => ({type:'range',from,to});
const species = items => ({type:'species',items});
const keys = def => Array.isArray(def.items) ? def.items : Object.keys(def.items);
const forms = {anthro:1,feral:1};
const standingRows = [
    ['freshman',21,32], ['sophomore',22,33], ['junior',23,34], ['senior',24,35],
    ["1st-year master's student",25,36], ["1st-year doctoral student",26,37],
];
const ages = rows => rows.flatMap(([name,lo,hi]) => Array.from({length:hi-lo+1},(_,i)=>name+', age '+(lo+i)));
const row = (tier, branch) => 'Requested {i} ('+tier+'): Name: {name} | Default: {'+branch+'} | '+(tier==='student' ?
    "Standing & Age: {standingAge} | Roommate Standing & Age: {roommateStandingAge} | Freshman Age: {freshmanAge} | Undergrad Field: {undergradField} | Master's Field: {mastersField} | Doctoral Field: {doctoralField}" :
    'Rank & Age: {facultyStandingAge} | Faculty Age: {facultyAge} | Field: {facultyField}')+
    ' | Breed nature: {breedNature} | Voice: {voice} | Confidence: {confidence}';
const allSpecies = {'rottweiler':forms,'Leonberger':forms,'red wolf':forms,'arctic wolf':forms,'red fox':forms,'fennec fox':forms,'Siberian tiger':forms,'spotted hyena':forms,'Lucario':{anthro:1},'Renamon':{anthro:1},'Arcanine':{feral:1},'Kyubimon':{feral:1},'wingless felkin':{feral:1},'fluffy Western dragon':forms,'sergal':forms};
const groups = {
    canine:['rottweiler','Leonberger','red wolf','arctic wolf'], dog:['rottweiler','Leonberger'], wolf:['red wolf','arctic wolf'],
    fox:['red fox','fennec fox'], feline:['Siberian tiger'], hyena:['spotted hyena'],
    pokemon:['Lucario','Arcanine'], digimon:['Renamon','Kyubimon'], felkin:['wingless felkin'], dragon:['fluffy Western dragon'],
    'magical beast':['Lucario','Arcanine','Renamon','Kyubimon','wingless felkin','fluffy Western dragon','sergal'],
};
function fixture() {
    const generators = {species:species(allSpecies),
        name:list(['Example Person']), standingAge:list(ages(standingRows)), roommateStandingAge:list(ages(standingRows.slice(0,2))),
        facultyStandingAge:list(ages([['lecturer',35,55],['full professor (tenured)',43,55]])),
        freshmanAge:range(21,32), facultyAge:range(35,55),
        undergradField:list(['Political Science','Economics']), mastersField:list(['History']), doctoralField:list(['Physics']), facultyField:list(['Biology']),
        breedNature:list(['strong','moderate','faint','one strong trait','against type']),
        voicePitch:list({'deep-voiced':30,'low-pitched':25,'baritone':25,'mid-pitched':20}),
        voiceTexture:list({'clear-voiced':20,'smooth-voiced':20,resonant:15,rich:10,velvety:10,gravelly:10,warm:10,bright:5}),
        voice:{...list(['{voicePitch}, {voiceTexture}']),template:true},
        confidence:list(['moderate','solid','high'])};
    for (const form of ['anthro','feral']) {
        generators['species'+form] = species(Object.fromEntries(Object.entries(allSpecies).filter(([,f])=>f[form]).map(([sp,f])=>[sp,{[form]:f[form]}])));
    }
    for(const tier of ['Student','Faculty']) generators['rowForm'+tier] = {...list(['{speciesanthro}','{speciesferal}']),template:true};
    const categories = {};
    Object.entries(groups).forEach(([word,names],i)=>{const k='group'+i;generators[k]=list(names);categories[word]=[k]});
    categories['magical creature']=categories['magical beast'];
    const requests = {species:'species', maxPeople:6, categories, groupClauses:true, strictRowForms:['rowFormStudent','rowFormFaculty'],
        forms:{anthro:['anthro','anthros','anthropomorphic'],feral:['feral','ferals']},
        tiers:{student:['student','students','roommate','roommates'],faculty:['professor','professors','lecturer','lecturers']},
        people:['character','characters','someone','stranger','strangers'],
        ageBounds:{listGenerators:['standingAge','roommateStandingAge','facultyStandingAge'],rangeGenerators:['freshmanAge','facultyAge']},
        fields:[{match:'\\bfreshm[ae]n\\b',tier:'student',contains:{standingAge:'freshman',roommateStandingAge:'freshman'}},{match:'\\blecturer\\b',tier:'faculty',contains:{facultyStandingAge:'lecturer'}},{match:'\\baged? (\\d{2})\\b',fix:{freshmanAge:'$1',facultyAge:'$1'},contains:{standingAge:'age $1',roommateStandingAge:'age $1',facultyStandingAge:'age $1'}}],
        rows:{student:row('student','rowFormStudent'),faculty:row('faculty','rowFormFaculty')},heading:'Requested candidates'};
    return {format:'cast-generator/1',id:'regression',name:'Neutral regression fixture',generators,requests,
        rowResolution:{version:1,academic:true,speciesTraits:Object.fromEntries(Object.keys(allSpecies).map(s=>[s,['observant','independent','sociable']]))},
        layout:['Dice',{requests:true},{repeat:4,item:'Student {i}: {rowFormStudent} | Voice: {voice}'},{repeat:3,item:'Faculty {i}: {rowFormFaculty} | Voice: {voice}'}],
        adaptiveDice:{version:1,openLayout:[0,1,2,3],openRepeats:{2:2,3:1}}};
}
const cast=fixture();
const compiled=compileCast(cast);
const seeds=Array.from({length:32},(_,i)=>'regression-'+i);
const requested = text => text.split('\n').filter(s=>/^Requested \d+ \(/.test(s));
const field=(line,key)=>line.split(' | ').find(s=>s.startsWith(key+': '))?.slice(key.length+2);
const roll=(c,message,seed='test',encounterPool='full')=>c.render(seededRandom(seed),{player:'Player'},{message,encounterPool});
function checkRow(line, allowed, form) {
    const got=field(line,'Default');
    assert.ok(got,'Missing Default field');
    const match=/^(anthro|feral) (.+)$/.exec(got);
    assert.ok(match,'Invalid species/form field');
    if(form) assert.equal(match[1],form);
    assert.ok(allowed.includes(match[2]),'Species outside the requested pool');
}
test('same seed produces identical output',()=>assert.equal(roll(compiled,'Two anthro wolves.'),roll(compiled,'Two anthro wolves.')));
test('group continuation applies count, standing, form and age to both people',()=>{
    const message='Inside, two of my roommates are already there; they got here before me. Two anthro canines; both freshman between ages 21 and 24. They do not know each other.';
    const p=compiled.read(message);
    assert.equal(p.length,2);
    for(const person of p){assert.deepEqual([...person.species.forms],['anthro']);assert.deepEqual(person.ageRange,[21,24]);assert.equal(person.tier,'student');assert.ok(person.contains.standingAge.includes('freshman'))}
    for(const seed of seeds){const rows=requested(roll(compiled,message,seed));assert.equal(rows.length,2);for(const r of rows){checkRow(r,groups.canine,'anthro');assert.equal(field(r,'Standing'),'freshman');assert.ok(Number(field(r,'Age'))>=21&&Number(field(r,'Age'))<=24);assert.ok(['Political Science','Economics'].includes(field(r,'Field')));assert.equal(field(r,'Freshman Age'),undefined);assert.equal(field(r,'Roommate Standing & Age'),undefined)}}
});
test('multiple distinct requests bind separately',()=>{
    for(const seed of seeds){const rows=requested(roll(compiled,'An anthro canine student and a feral magical beast student.',seed));assert.equal(rows.length,2);checkRow(rows[0],groups.canine,'anthro');checkRow(rows[1],groups['magical beast'],'feral')}
});
test('literal species and category × compatible form matrix',()=>{
    for(const [word,names] of [...Object.entries(groups),...Object.keys(allSpecies).map(n=>[n,[n]])]){
        for(const form of ['anthro','feral']){
            const eligible=names.filter(s=>allSpecies[s][form]);
            if(!eligible.length)continue;
            for(const seed of seeds){const rows=requested(roll(compiled,'One '+form+' '+word+' student.',seed));assert.equal(rows.length,1);checkRow(rows[0],eligible,form)}
        }
    }
});
test('impossible form is rejected locally',()=>{
    const output=roll(compiled,'An anthro Arcanine student.');
    const rows=requested(output);
    assert.equal(rows.length,1);
    assert.match(rows[0],/\[MISMATCH - No compatible/);
    assert.equal(output.split('\n').filter(s=>/^Student \d+:/.test(s)).length,4);
    assert.equal(output.split('\n').filter(s=>/^Faculty \d+:/.test(s)).length,3);
});
test('one impossible request preserves valid requests before and after it',()=>{
    for(const seed of seeds){
        const output=roll(compiled,'An anthro red wolf student. An anthro Arcanine student. A feral arctic wolf student.',seed);
        const rows=requested(output);
        assert.equal(rows.length,3);
        checkRow(rows[0],['red wolf'],'anthro');
        assert.match(rows[1],/\[MISMATCH - No compatible/);
        checkRow(rows[2],['arctic wolf'],'feral');
        assert.equal(output.split('\n').filter(s=>/^Student \d+:/.test(s)).length,4);
    }
});
test('size selectors intersect with species and form despite tiny branch weights',()=>{
    const cfg=fixture(),g=cfg.generators;
    for(const tier of ['Student','Faculty']){
        const k='rowForm'+tier;
        g[k].items=Object.fromEntries(g[k].items.map(v=>[v,2084]));
        for(const form of ['anthro','feral'])for(const size of ['Small','Large']){
            const key=tier.toLowerCase()+form+'Size'+size;
            g[key]=list([size.toLowerCase()]);
            g[k].items['{species'+form+'} | Size: {'+key+'}']=0.000002;
        }
    }
    for(const [word,size] of [['huge','sizelarge'],['tiny','sizesmall']]){
        cfg.requests.fields.push({match:'\\b'+word+'\\b',contains:{rowFormStudent:size,rowFormFaculty:size}});
    }
    const c=compileCast(cfg);
    for(const seed of seeds)for(const [form,sp] of [['anthro','rottweiler'],['feral','red wolf'],['anthro','Lucario'],['feral','Arcanine']])for(const role of ['student','lecturer'])for(const [word,size] of [['huge','large'],['tiny','small']]){
        const rows=requested(roll(c,'A '+word+' '+form+' '+sp+' '+role+'.',seed));
        assert.equal(rows.length,1);
        checkRow(rows[0],[sp],form);
        assert.equal(field(rows[0],'Size'),size);
    }
    for(const seed of seeds){
        for(const message of ['A huge tiny anthro wolf student.', 'A huge anthro wolf student beside a tiny table.']){
            const rows=requested(roll(c,message,seed));
            assert.equal(rows.length,1);
            checkRow(rows[0],groups.wolf,'anthro');
            assert.equal(field(rows[0],'Size'),undefined);
        }
        const invalid=requested(roll(c,'A huge tiny anthro Arcanine student.',seed));
        assert.equal(invalid.length,1);
        assert.match(invalid[0],/\[MISMATCH - No compatible/);
    }
});
test('same species may appear in two requested records',()=>{const rows=requested(roll(compiled,'Two anthro red wolves.'));assert.equal(rows.length,2);rows.forEach(r=>checkRow(r,['red wolf'],'anthro'))});
test('faculty standing, age and discipline resolve together',()=>{
    for(const seed of seeds){const rows=requested(roll(compiled,'An anthro wolf lecturer aged 40.',seed));assert.equal(rows.length,1);assert.equal(field(rows[0],'Standing'),'lecturer');assert.equal(field(rows[0],'Age'),'40');assert.equal(field(rows[0],'Field'),'Biology');assert.equal(field(rows[0],'Faculty Age'),undefined)}
});
test('unspecified standing retains alternatives',()=>{const r=requested(roll(compiled,'An anthro wolf student.'))[0];assert.ok(field(r,'Standing & Age'));assert.ok(field(r,'Roommate Standing & Age'));assert.equal(field(r,'Standing'),undefined)});
test('nature comes from chosen species and voice has exactly two components',()=>{
    const seen=new Set();
    for(let i=0;i<128;i++){const r=requested(roll(compiled,'An anthro red wolf student.','nature-'+i))[0];const nature=field(r,'Breed nature');assert.ok(nature.includes('('));const strength=nature.split(' (')[0];seen.add(strength);if(strength==='one strong trait')assert.ok(['observant','independent','sociable'].includes(nature.match(/\((.*)\)/)[1]));const voice=field(r,'Voice').split(', ');assert.equal(voice.length,2);assert.ok(keys(cast.generators.voicePitch).includes(voice[0]));assert.ok(keys(cast.generators.voiceTexture).includes(voice[1]))}
    assert.equal(seen.size,5);
});
test('quiet, open and explicit request layouts',()=>{assert.equal(roll(compiled,'The door is closed.','q','quiet'),'');const open=roll(compiled,'The door is closed.','q','open');assert.equal(open.split('\n').filter(s=>/^Student \d+:/.test(s)).length,2);assert.equal(requested(roll(compiled,'An anthro wolf student.','q','quiet')).length,1)});
test('invalid template fails compilation',()=>{const bad=fixture();bad.layout.push('{missing}');assert.throws(()=>compileCast(bad),/missing/)});

// Optional real-cast audit: compile its actual configuration without rendering its
// private narrative fields. Compare real category/form data and parser constraints.
if(process.env.CAST_FILE){
    const actual=JSON.parse(readFileSync(process.env.CAST_FILE,'utf8'));
    const g=actual.generators,r=actual.requests;
    const rawSpecies=g[r.species||'species'].items;
    const namesFor=word=>[...new Set((r.categories[word]||[]).flatMap(k=>keys(g[k])).filter(s=>s in rawSpecies))];
    const base=compileCast(actual);
    test('exported cast: voice options and removed species',()=>{
        assert.deepEqual(keys(g.voicePitch).sort(),keys(cast.generators.voicePitch).sort());
        assert.deepEqual(keys(g.voiceTexture).sort(),keys(cast.generators.voiceTexture).sort());
        assert.equal(g.voiceVolume,undefined);
        for(const name of ['kitsune','nine-tailed fox','dire wolf','Garurumon','maned wolf','red wolf'])assert.ok(!Object.keys(rawSpecies).some(s=>s.toLowerCase()===name.toLowerCase()));
        const canines=namesFor('canine');assert.ok(canines.includes('gray wolf'));assert.ok(!canines.includes('red fox'));
        for(const name of ['Lucario','Arcanine','Renamon','Kyubimon','sergal'])assert.ok(namesFor('magical beast').includes(name),'Missing magical species '+name);
    });
    test('exported cast: every literal category and form parses correctly',()=>{
        for(const word of Object.keys(groups)){
            const names=namesFor(word);
            if(!names.length)continue;
            for(const form of ['anthro','feral']){
                if(!names.some(s=>rawSpecies[s][form]))continue;
                const p=base.read('Two '+form+' '+word+' students.');
                assert.equal(p.length,2,word+' '+form);
                for(const person of p){assert.deepEqual([...person.species.names].sort(),names.sort());assert.deepEqual([...person.species.forms],[form]);assert.equal(person.tier,'student')}
            }
        }
    });
    test('exported cast: exact opening request',()=>{
        const p=base.read('Inside, two of my roommates are already there; they must have gotten here a minute or two before me. Two anthro canines; both freshman between ages 21 and 24. They do not know each other any better than I know either of them.');
        assert.equal(p.length,2);
        for(const person of p){assert.deepEqual([...person.species.forms],['anthro']);assert.deepEqual([...person.species.names].sort(),namesFor('canine').sort());assert.deepEqual(person.ageRange,[21,24]);assert.ok(person.contains.standingAge.includes('freshman'))}
    });
}


test('additive personality requests preserve random counts and deduplicate',()=>{
    const cfg=fixture();
    cfg.generators.temperament={type:'choose',count:2,items:['cheerful','sunny','reserved','curious','patient','direct','calm','witty'],exclusive:[['cheerful','sunny']],join:', '};
    cfg.generators.insecurity={type:'list',items:['being misunderstood','being unprepared','being boring','being unreliable'],join:', '};
    cfg.requests.tagFields={
        temperament:{mode:'append',patterns:['\\btemperament:\\s*([^.!?;\\n]+)']},
        insecurity:{mode:'append',patterns:['\\binsecurit(?:y|ies):\\s*([^.!?;\\n]+)']}
    };
    cfg.requests.rows.student+=' | Temperament: {temperament} | Insecurity: {insecurity}';
    const c=compileCast(cfg);
    for(const seed of seeds){
        const cases=[
            ['An anthro wolf student.',2,1,[],[]],
            ['An anthro wolf student, temperament: cheerful and reserved; his insecurity: being boring.',4,2,['cheerful','reserved'],['being boring']],
            ['An anthro wolf student, temperament: cheerful and cheerful; his insecurity: being boring and being boring.',3,2,['cheerful'],['being boring']],
            ['An anthro wolf student, temperament: cheerful and sunny.',3,1,['sunny'],[]],
            ['An anthro wolf student, insecurities: being boring and being unprepared.',2,3,[],['being boring','being unprepared']]
        ];
        for(const [message,nt,ni,traits,fears] of cases){
            const rows=requested(roll(c,message,seed));
            assert.equal(rows.length,1);
            const t=field(rows[0],'Temperament').split(', ');
            const i=field(rows[0],'Insecurity').split(', ');
            assert.equal(t.length,nt);
            assert.equal(i.length,ni);
            assert.equal(new Set(t).size,nt);
            assert.equal(new Set(i).size,ni);
            for(const trait of traits)assert.ok(t.includes(trait));
            for(const fear of fears)assert.ok(i.includes(fear));
            assert.ok(!(t.includes('cheerful')&&t.includes('sunny')));
        }
    }
});


test('six-level breed nature selects distinct species traits and preserves legacy labels',()=>{
    const traits=['loyal','alert','curious','patient','social','independent'];
    for(const pool of [traits,traits.slice(0,3)]){
        for(const level of [1,2,3,4,5,6,'strong','moderate','faint','one strong trait','against type']){
            const label=typeof level==='number'?level+'/6':level;
            const cfg={format:'cast-generator/1',id:'nature-test',
                generators:{breedNature:{type:'list',items:[label]}},
                layout:[{repeat:1,item:'Student {i} | Default: anthro red wolf | Breed nature: {breedNature}'}],
                rowResolution:{version:1,speciesTraits:{'red wolf':pool}}};
            const c=compileCast(cfg);
            for(let i=0;i<64;i++){
                const out=c.render(seededRandom(i));
                assert.equal(out,c.render(seededRandom(i)));
                const got=out.match(/Breed nature: .*? \((.*)\)$/)?.[1];
                assert.ok(got);
                if(level===1)assert.equal(got,'no breed tendencies');
                else if(typeof level==='number'||level==='one strong trait'){
                    const expected=level===6?pool.length:level==='one strong trait'?1:Math.min(level-1,pool.length);
                    const picked=got.split(', ');
                    assert.equal(picked.length,expected);
                    assert.equal(new Set(picked).size,expected);
                    assert.ok(picked.every(p=>pool.includes(p)));
                }else if(level==='against type'){
                    assert.equal(got,'typical tendencies are not characteristic of this individual: '+pool.join(', '));
                }else assert.equal(got,pool.join(', '));
            }
        }
    }
});


test('supernatural nature and breed displacement across all six levels and four displacement modes',()=>{
    const base=['loyal','alert','curious','patient','social','independent'];
    const alignment=['loyal','patient','calm','generous','observant','determined'];
    for(const kind of ['Hellhound','Cosmic cat'])for(let bl=1;bl<=6;bl++)for(let sl=1;sl<=6;sl++)for(const d of ['unchanged','partial','heavy','total']){
        const superKey=kind==='Hellhound'?'Iron':'Celestial';
        const nature=kind==='Hellhound'?'Hellhound':'Cosmic';
        const cfg={format:'cast-generator/1',id:'neutral-nature',generators:{},
            layout:[{repeat:1,item:'Default: anthro red wolf '+kind.toLowerCase()+' | Breed nature: '+bl+'/6 | '+kind+': '+superKey+'; '+nature+' nature: '+sl+'/6 — example; Breed displacement: '+d+'.'}],
            rowResolution:{version:1,speciesTraits:{'red wolf':base},supernaturalTraits:{[superKey]:alignment}}};
        const c=compileCast(cfg);
        for(let i=0;i<16;i++){
            const out=c.render(seededRandom(i));
            assert.equal(out,c.render(seededRandom(i)));
            const basePart=out.split(' | ')[1],superPart=out.split(' | ')[2];
            const bn=bl===6?base.length:bl-1,sn=sl===6?alignment.length:sl-1;
            const kept=(bl===1||sl===1||d==='unchanged')?bn:d==='total'?0:d==='heavy'?1:Math.max(1,Math.ceil(bn/2));
            const baseTraits=base.filter(k=>new RegExp('\\b'+k+'\\b').test(basePart));
            assert.equal(baseTraits.length,kept,basePart);
            const superTraits=alignment.filter(k=>new RegExp('\\b'+k+'\\b').test(superPart));
            assert.equal(superTraits.length,sn,superPart);
            for(const k of superTraits)assert.equal(superPart.includes(k+' (reinforced)'),baseTraits.includes(k));
            assert.ok(!superPart.includes('Breed displacement: .'));
        }
    }
    const legacy={format:'cast-generator/1',id:'legacy-nature',generators:{},
        layout:[{repeat:1,item:'Default: anthro red wolf hellhound | Breed nature: strong | Hellhound: Iron; Hellhound nature: 4/6 — example; Breed displacement: heavy.'}],
        rowResolution:{version:1,speciesTraits:{'red wolf':base},supernaturalTraits:{Iron:alignment}}};
    assert.match(compileCast(legacy).render(seededRandom(1)),/Breed displacement: heavy\./);
});
test('rank-up rolls retain quiet suppression and provide reproducible keyword orders',()=>{
    const alignment=['loyal','patient','calm','generous','observant','determined'];
    const cfg={format:'cast-generator/1',id:'rank-test',generators:{},
        layout:['[DICE FOR THIS REPLY]',{repeat:2,item:'Student {i}'}],
        adaptiveDice:{version:1,openLayout:[0,1],openRepeats:{1:1}},
        rowResolution:{version:1,rankUp:{trigger:'\\b(?:awakens|rank up)\\b'},supernaturalTraits:{Iron:alignment}}};
    for(const tier of ['Moderate','Strong','Extreme','Maximum']){
        cfg.generators['superImpact'+tier]=list(['3/6']);
        cfg.generators['breedDisplace'+tier]=list(['partial']);
    }
    const c=compileCast(cfg);
    for(let i=0;i<32;i++){
        const render=(message,encounterPool)=>c.render(seededRandom(i),{}, {message,encounterPool});
        assert.equal(render('He studies.','quiet'),'');
        const q=render('He awakens.','quiet');
        assert.match(q,/RANK-UP/);
        assert.doesNotMatch(q,/Student \d/);
        assert.match(q,/Maximum: impact 3\/6, displacement partial/);
        const shuffled=q.split('Shuffled alignment keyword draw order: Iron: ')[1].split(', ');
        assert.deepEqual([...shuffled].sort(),[...alignment].sort());
        assert.equal(q,render('He awakens.','quiet'));
        assert.match(render('He awakens.','open'),/Student 1/);
        assert.doesNotMatch(render('He awakens.','open'),/Student 2/);
        assert.match(render('He awakens.','full'),/Student 2/);
        assert.doesNotMatch(render('He studies.','full'),/RANK-UP/);
    }
});


test('geometry: standing heights, support offsets, posture uncertainty and latest-state scope',()=>{
    const cfg={version:1,playerStanding:{crown:60,eyes:56,shoulders:49,chest:43,navel:36}};
    const body=(h,e,s,c,n,k)=>h+' tall, 2,750 lb; standing heights from floor: eyes '+e+', shoulders '+s+', chest '+c+', navel '+n+', knees '+k+')';
    const marco=body('6 ft 2 in','5 ft 9 in','5 ft 1 in','4 ft 5 in','3 ft 8 in','1 ft 9 in');
    const record=standingRecord(marco,'anthro');
    assert.deepEqual(record,{form:'anthro',crown:74,eyes:69,shoulders:61,chest:53,navel:44,knees:21});
    assert.equal(alignment(56,record),'3 in above chest, 5 in below shoulders');
    const jalil=standingRecord(body('7 ft 9 in','7 ft 2 in','6 ft 4 in','5 ft 7 in','4 ft 8 in','2 ft 2 in'),'anthro');
    assert.equal(alignment(56,jalil),'level with navel');
    assert.equal(alignment(60,record),'7 in above chest, 1 in below shoulders');
    const feral=standingRecord('16 ft 7 in tall at the shoulder; standing heights from floor: shoulders/back 16 ft 7 in, chest 12 ft 5 in, elbow 8 ft 4 in, wrist 4 ft 2 in)','feral');
    assert.equal(feral.shoulders,199);
    assert.equal(feral.eyes,undefined);
    assert.equal(feral.crown,undefined);
    for(let height=66;height<=108;height++){
        for(let support=0;support<=36;support+=3){
            const standing={form:'anthro',crown:height,eyes:height-5,chest:Math.round(height*.72)};
            const live=liveRecord({posture:'standing',support},standing);
            assert.equal(live.crown,height+support);
            assert.equal(live.eyes,height-5+support);
            assert.equal(live.chest,standing.chest+support);
        }
    }
    assert.deepEqual(liveRecord({posture:'seated',support:24},record),{});
    assert.deepEqual(liveRecord({posture:'seated',support:24,eyes:56},record),{eyes:56});
    assert.deepEqual(liveRecord({posture:'standing'},record),{});
    assert.deepEqual(liveRecord({posture:'seated',support:24,eyes:12},record),{});
    assert.equal(augmentStandingRow('Requested 1 (student): Name: Marco | Anthro: '+marco,cfg).split('Standing geometry (in): ')[1],
        'crown=74, eyes=69, shoulders=61, chest=53, navel=44, knees=21; standing player eyes: 3 in above chest, 5 in below shoulders; standing height difference NPC minus player=14 in');
    assert.equal(augmentStandingRow('Category: wolf',cfg),'Category: wolf');
    const card='<npc>\nName: Marco\nBody: anthro wolf; '+marco+'\n</npc>';
    const state='<state>\nGeometry: Player; posture=standing; support=0\nGeometry: Marco; posture=standing; support=12\n</state>';
    const chat=[{mes:card},{mes:state},{is_user:true,mes:'I walk away.'}];
    const out=geometryContext(chat,'Player',cfg);
    assert.match(out,/previous completed state/);
    assert.match(out,/Marco: standing; support=12; crown=86, eyes=81/);
    assert.doesNotMatch(geometryContext([...chat,{mes:'<state>\nGeometry: Player; posture=standing; support=0\n</state>'}],'Player',cfg),/Marco/);
    assert.equal(geometryContext([...chat,{mes:'No completed state.'}],'Player',cfg),'');
    assert.equal(geometryContext(chat,'Player',{}),'');
});
test('geometry: each individual repeated dice row receives its own static resolution, legacy and quiet mode unchanged',()=>{
    const cfg={format:'cast-generator/1',id:'geometry-fixture',generators:{},
        layout:['Dice',{repeat:3,item:'Student {i}: Name: Example | Anthro: 6 ft 2 in tall; standing heights from floor: eyes 5 ft 9 in, shoulders 5 ft 1 in, chest 4 ft 5 in)'}],
        adaptiveDice:{version:1,openLayout:[0,1],openRepeats:{1:1}},
        geometry:{version:1,playerStanding:{crown:60,eyes:56}}};
    const c=compileCast(cfg);
    const full=c.render(seededRandom(1));
    const lines=full.split('\n').filter(x=>x.startsWith('Student '));
    assert.equal(lines.length,3);
    for(const line of lines)assert.match(line,/Standing geometry \(in\): crown=74, eyes=69, shoulders=61, chest=53; standing player eyes: 3 in above chest, 5 in below shoulders/);
    assert.equal(c.render(seededRandom(1),{},{encounterPool:'quiet'}),'');
    assert.equal(c.render(seededRandom(1),{},{encounterPool:'open'}).split('\n').filter(x=>x.includes('Standing geometry (in)')).length,1);
    delete cfg.geometry;
    assert.doesNotMatch(compileCast(cfg).render(seededRandom(1)),/Standing geometry/);
});

import {bodyModel,projectPose,pairGeometry,surfaceFit} from '../postures.js';

test('v2 posture model: body proportions, elevation, pairwise and footprint consistency',()=>{
    const anthro=bodyModel({form:'anthro',crown:74,eyes:69,shoulders:61,chest:53,navel:44,knees:21},'6 ft 2 in tall, 3 ft 9 in wide, arm 2 ft 6 in');
    assert.equal(anthro.width,45);
    assert.equal(anthro.arm,30);
    assert.equal(anthro.depth,38.3);
    assert.equal(anthro.depthEstimated,true);
    const feral=bodyModel({form:'feral',shoulders:199,chest:149,elbow:100,wrist:50},'16 ft 7 in tall at the shoulder, 20 ft 8 in wide, 27 ft 5 in long, head 5 ft long');
    assert.equal(feral.width,248);
    assert.equal(feral.length,329);
    assert.equal(feral.head,60);
    assert.ok(feral.points.eyes>199);
    for(const [model,poses] of [[anthro,['standing','seated','kneeling','crouched','bent','reclined','prone','side','curled']],[feral,['standing','haunches','seated','crouched','prone','side','curled','reclined']]]){
        for(const posture of poses){
            const p=projectPose(model,{posture,support:0,x:0,y:0,heading:0});
            assert.ok(p,posture);
            assert.ok(p.envelope.width>0&&p.envelope.depth>0);
            for(let support=0;support<=72;support+=3){
                const lifted=projectPose(model,{posture,support,x:0,y:0,heading:90});
                for(const k of Object.keys(p.landmarks))assert.ok(Math.abs(lifted.landmarks[k]-p.landmarks[k]-support)<.11);
                assert.deepEqual(lifted.envelope,p.envelope);
                assert.ok(Math.abs((lifted.bounds.maxY-lifted.bounds.minY)-p.envelope.depth)<.11);
            }
        }
        assert.equal(projectPose(model,{posture:'standing'}),null);
        assert.equal(projectPose(model,{posture:'unknown',support:0}),null);
    }
    const stand=projectPose(anthro,{posture:'standing',support:0,x:0,y:0,heading:0});
    const seat=projectPose(anthro,{posture:'seated',support:24,x:0,y:0,heading:0});
    assert.equal(stand.landmarks.eyes,69);
    assert.ok(seat.landmarks.eyes<69);
    assert.ok(projectPose(feral,{posture:'haunches',support:0}).landmarks.eyes>projectPose(feral,{posture:'prone',support:0}).landmarks.eyes);
    assert.ok(projectPose(anthro,{posture:'prone',support:0}).envelope.depth>stand.envelope.depth);
    const other=projectPose(anthro,{posture:'standing',support:12,x:100,y:0,heading:0});
    assert.deepEqual(pairGeometry(other,stand),{eyeDifference:12,envelopeGap:61.7,envelopesOverlap:false});
    assert.equal(surfaceFit(stand,{width:100,depth:100,x:0,y:0}),'within envelope');
    assert.equal(surfaceFit(stand,{width:10,depth:10,x:0,y:0}),'extends beyond envelope');
});
test('v2 geometry macro uses named surface elevations and compares all same-room pairs',()=>{
    const cfg={version:2,playerStanding:{form:'anthro',crown:60,eyes:56,width:15,depth:9}};
    const card='<npc>\nName: Example\nBody: anthro wolf; 6 ft 2 in tall, 3 ft 9 in wide; standing heights from floor: eyes 5 ft 9 in, shoulders 5 ft 1 in, chest 4 ft 5 in)\n</npc>';
    const card2='<npc>\nName: Another\nBody: feral wolf; 10 ft tall at the shoulder, 8 ft wide, 15 ft long, head 3 ft long; standing heights from floor: shoulders/back 10 ft, chest 7 ft 6 in)\n</npc>';
    const state='<state>\nSurface: couch; room=living; height=24; width=240; depth=360; x=0; y=0\nGeometry: Player; posture=standing; room=living; support=0; x=100; y=0; heading=0\nGeometry: Example; posture=seated; surface=couch; x=0; y=0; heading=0\nGeometry: Another; posture=haunches; room=living; support=0; x=200; y=0; heading=90\n</state>';
    const out=geometryContext([{mes:card},{mes:card2},{mes:state}], 'Player',cfg);
    assert.match(out,/Example: seated; surface=couch; support=24/);
    assert.match(out,/Example \/ Another: eye difference/);
    assert.match(out,/horizontal envelope gap=/);
    const separated=geometryContext([{mes:card},{mes:card2},{mes:state.replace('posture=haunches; room=living','posture=haunches; room=other')}], 'Player',cfg);
    assert.doesNotMatch(separated,/Example \/ Another:/);
    const row=augmentStandingRow('Requested 1 (student): Name: Example | Anthro: 6 ft 2 in tall, 3 ft 9 in wide; standing heights from floor: eyes 5 ft 9 in)',cfg);
    assert.match(row,/width=45/);
    assert.match(row,/Posture estimates/);
});


test('singular roommate and successive bare species/academic descriptors form one request',()=>{
    const prompts=[
        'One of my roommates is already here. An anthro canine; a freshman between ages 21 and 24.',
        'Inside is one of my roommates. (Anthro canines; a freshman between ages 21 and 24.)',
        'Anthro canines; a freshman between ages 21 and 24.',
        'An anthro canine freshman, 21–24.',
        'One of my roommates is already here. An anthro canine. A freshman aged 21 to 24.',
    ];
    for(const prompt of prompts){
        const parsed=compiled.read(prompt);
        assert.equal(parsed.length,1,prompt);
        assert.equal(parsed[0].tier,'student',prompt);
        assert.deepEqual([...parsed[0].species.forms],['anthro'],prompt);
        assert.deepEqual(parsed[0].ageRange,[21,24],prompt);
        for(const seed of seeds){
            const rows=requested(roll(compiled,prompt,seed));
            assert.equal(rows.length,1,prompt);
            checkRow(rows[0],groups.canine,'anthro');
            assert.equal(field(rows[0],'Standing'),'freshman');
            assert.ok(Number(field(rows[0],'Age'))>=21&&Number(field(rows[0],'Age'))<=24);
        }
    }
    const distinct=compiled.read('An anthro canine student and a feral magical beast student.');
    assert.equal(distinct.length,2);
});

test('a pronoun sentence describes the person just brought up instead of adding one',()=>{
    const one=[
        "I walk inside, to see that one of my roommates is already here. He's an anthro canine; a freshman between ages 21 and 24.",
        "One of my roommates is already here. He's an anthro canine, a freshman between ages 21 and 24.",
        "One of my roommates is already here. He is a big anthro canine. He's a freshman aged 21 to 24.",
        "Someone is sitting on the couch. He's an anthro canine; a freshman between ages 21 and 24.",
        "I walk inside, to see that one of my roommates is already here. He's a totally naked, very sweaty anthro canine; a freshman between ages 21 and 24.",
    ];
    for(const prompt of one){
        const parsed=compiled.read(prompt);
        assert.equal(parsed.length,1,prompt);
        assert.deepEqual([...parsed[0].species.forms],['anthro'],prompt);
        assert.deepEqual(parsed[0].ageRange,[21,24],prompt);
        for(const seed of seeds.slice(0,8)){
            const rows=requested(roll(compiled,prompt,seed));
            assert.equal(rows.length,1,prompt);
            checkRow(rows[0],groups.canine,'anthro');
            assert.equal(field(rows[0],'Standing'),'freshman',prompt);
        }
    }
    const named=compiled.read("A red wolf walks in. He's an anthro.");
    assert.equal(named.length,1);
    assert.deepEqual([...named[0].species.names],['red wolf']);
    assert.deepEqual([...named[0].species.forms],['anthro']);
    const both=compiled.read("Two of my roommates are here. They're anthro foxes.");
    assert.equal(both.length,2);
    both.forEach(p=>assert.deepEqual([...p.species.forms],['anthro']));
    assert.equal(compiled.read("My roommate is here. He's talking to a hyena.").length,2);
    assert.equal(compiled.read("A red wolf walks in. He's with a hyena.").length,2);
    assert.equal(compiled.read("A red wolf walks in. He's a hyena too, somehow.").length,2);
});

test('a descriptor that goes on after a comma still describes the person just brought up',()=>{
    const one=[
        "I walk inside, to see that one of my roommates is already here: an anthro canine; a freshman between ages 21 and 24, totally naked and very sweaty.",
        "One roommate is already here. Anthro canine, freshman, age 21-24. Totally naked, very sweaty.",
        "One of my roommates is here. An anthro canine, sweaty from the heat. A freshman aged 21 to 24, still catching his breath.",
    ];
    for(const prompt of one){
        const parsed=compiled.read(prompt);
        assert.equal(parsed.length,1,prompt);
        assert.deepEqual([...parsed[0].species.forms],['anthro'],prompt);
        assert.deepEqual(parsed[0].ageRange,[21,24],prompt);
        for(const seed of seeds.slice(0,8)){
            const rows=requested(roll(compiled,prompt,seed));
            assert.equal(rows.length,1,prompt);
            checkRow(rows[0],groups.canine,'anthro');
            assert.equal(field(rows[0],'Standing'),'freshman',prompt);
        }
    }
    assert.equal(compiled.read("A red wolf is here. An anthro fox walks in after him.").length,2);
    assert.equal(compiled.read("A red wolf is here. A freshman walks in after him.").length,2);
});

test('naming the same person again describes him instead of adding a second one',()=>{
    const one=[
        "*I lost a bet to a feral red wolf, and now I'm tied across his back.* *The wolf is a freshman aged 22.*",
        "*I lost a bet to a feral red wolf.* *He's a red wolf freshman aged 22.*",
        "*The feral red wolf who won the bet ties me up. The red wolf is a freshman aged 22.*",
        "*A feral red wolf won the bet, and the big sweaty wolf is a freshman aged 22.*",
        "A feral red wolf won the bet. That wolf is a freshman aged 22.",
    ];
    for(const prompt of one){
        const parsed=compiled.read(prompt);
        assert.equal(parsed.length,1,prompt);
        assert.deepEqual([...parsed[0].species.names],['red wolf'],prompt);
        assert.deepEqual([...parsed[0].species.forms],['feral'],prompt);
        assert.equal(parsed[0].tier,'student',prompt);
        for(const seed of seeds.slice(0,8)){
            const rows=requested(roll(compiled,prompt,seed));
            assert.equal(rows.length,1,prompt);
            checkRow(rows[0],['red wolf'],'feral');
            assert.equal(field(rows[0],'Standing'),'freshman',prompt);
            assert.equal(field(rows[0],'Age'),'22',prompt);
        }
    }
    const group=compiled.read('Two anthro wolves are here. The wolves are freshmen.');
    assert.equal(group.length,2);
    group.forEach(p=>{assert.deepEqual([...p.species.forms],['anthro']);assert.ok(p.contains.standingAge.includes('freshman'))});
    assert.equal(compiled.read('A red wolf is here. The other wolf is a freshman.').length,2);
    assert.equal(compiled.read('A feral red wolf is here. The anthro wolf is a freshman.').length,2);
    assert.equal(compiled.read('A hyena is here. The wolf is a freshman.').length,2);
    assert.equal(compiled.read('I lost the bet to a feral wolf.').length,1);
    assert.equal(compiled.read('A red wolf walks in. He\'s a hyena too, somehow.').length,2);
});

test('a mention that says nothing about the person asks for no row',()=>{
    assert.equal(compiled.read('Someone notices my kink list as he walks in.').length,0);
    assert.equal(compiled.read('Out of character notes: the newcomer needs a character card.').length,0);
    const one=compiled.read("*The new arrival is an anthro canine freshman aged 22.*\n\n*Someone notices my kink list as he walks in.*\n\nOut of character notes: newcomer needs a character card.");
    assert.equal(one.length,1);
    assert.deepEqual([...one[0].species.forms],['anthro']);
    assert.equal(one[0].tier,'student');
    assert.equal(compiled.read("Someone is sitting on the couch. He's an anthro canine.").length,1);
    assert.equal(compiled.read('A stranger walks in, a freshman.').length,1);
});

test('replacement generation excludes discarded reply, but continuation preserves selected state',()=>{
    const config={version:2,playerStanding:{form:'anthro',crown:60,eyes:56,width:15,depth:9}};
    const card=name=>'<npc>\nName: '+name+'\nBody: anthro wolf; 6 ft 2 in tall, 3 ft 9 in wide; standing heights from floor: eyes 5 ft 9 in, shoulders 5 ft 1 in, chest 4 ft 5 in)\n</npc>';
    const state=name=>'<state>\nPresent: Player; '+name+'\nGeometry: Player; posture=standing; room=living; support=0\nGeometry: '+name+'; posture=standing; room=living; support=0\n</state>';
    const accepted={mes:card('Accepted')+'\n'+state('Accepted')};
    const prompt={is_user:true,mes:'I greet another roommate.'};
    const discarded={mes:card('Discarded')+'\n'+state('Discarded')};
    const chat=[{is_user:true,mes:'I enter.'},accepted,prompt,discarded];
    for(const type of ['regenerate','swipe']){
        assert.deepEqual(generationHistory(chat,type),chat.slice(0,3));
        const out=geometryContext(chat,'Player',config,{type});
        assert.match(out,/Accepted:/);
        assert.doesNotMatch(out,/Discarded/);
        assert.equal(geometryContext([prompt,discarded],'Player',config,{type}),'');
        assert.equal(geometryContext([discarded],'Player',config,{type}),'');
        assert.deepEqual(generationHistory(chat.slice(0,3),type),chat.slice(0,3));
    }
    assert.match(geometryContext(chat,'Player',config,{type:'continue'}),/Discarded:/);
    assert.match(geometryContext([...chat,{is_user:true,mes:'I say hello.'}],'Player',config,{type:'normal'}),/Discarded:/);
    assert.equal(chat.length,4);
});


test('opt-in requested layout excludes all ordinary candidates, while previews and old casts retain them',()=>{
    const config=fixture();
    config.adaptiveDice.requestedLayout=[0,1];
    const c=compileCast(config);
    for(const mode of ['quiet','open','full']){
        const output=roll(c,'One anthro canine freshman aged 21–24.','requested-only',mode);
        assert.equal(requested(output).length,1);
        assert.doesNotMatch(output,/^(?:Student|Faculty) \d+:/m);
        checkRow(requested(output)[0],groups.canine,'anthro');
        assert.equal(field(requested(output)[0],'Standing'),'freshman');
        assert.ok(Number(field(requested(output)[0],'Age'))>=21&&Number(field(requested(output)[0],'Age'))<=24);
        assert.equal(requested(roll(c,'Two anthro canines; both freshmen aged 21–24.','two',mode)).length,2);
    }
    assert.equal(roll(c,'I look at the window.','quiet','quiet'),'');
    assert.match(roll(c,'','preview','full'),/^Student 1:/m);
    assert.match(roll(c,'I look at the window.','open','open'),/^Student 1:/m);
    assert.match(roll(compiled,'One anthro canine freshman aged 21–24.','old','full'),/^Student 1:/m);
    const invalid=fixture();
    invalid.adaptiveDice.requestedLayout=[0,1,2];
    assert.throws(()=>compileCast(invalid),/requestedLayout/);
});

test('standing landmark aliases and semicolon delimiters retain all supplied neutral measurements',()=>{
    const prefix='anthro red wolf; 5,500 lb, 7 ft 1 in tall, 5 ft wide, hand 11 in long, arm 2 ft 10 in; ';
    const values='eyes 6 ft 7 in, shoulders 5 ft 10 in, chest 5 ft 1 in, navel 4 ft 3 in, knees 2 ft';
    const expected={form:'anthro',crown:85,eyes:79,shoulders:70,chest:61,navel:51,knees:24};
    for(const label of ['standing heights from floor','standing landmarks']){
        for(const suffix of [')','; stride estimate', '']){
            assert.deepEqual(standingRecord(prefix+label+': '+values+suffix,'anthro'),expected);
        }
    }
    const row='Requested 1 (student): Name: Example | Anthro: '+prefix+'standing landmarks: '+values+'; stride estimate';
    const cfg={version:2,compactStanding:true,playerStanding:{form:'anthro',crown:60,eyes:56,width:15,depth:9}};
    const compact=augmentStandingRow(row,cfg);
    assert.ok(compact.startsWith(row));
    const derived=compact.split(' | Standing geometry (in): ')[1].split(' | Posture estimates')[0];
    assert.match(derived,/recorded landmarks in body; derived: hip=42.5/);
    assert.doesNotMatch(derived.split('; standing player eyes:')[0],/\b(?:crown|eyes|shoulders|chest|navel|knees|width)=/);
    assert.match(derived,/5 in above navel, 5 in below chest/);
    assert.match(compact,/crouched eyes=59.9/);
    assert.match(augmentStandingRow(row,{...cfg,compactStanding:false}),/Standing geometry \(in\): crown=85, eyes=79/);
});


test('standing crown, standing gaze, and height difference are independent comparisons',()=>{
    const row='Requested 1 (student): Name: Example Person | Anthro: 8,400 lb, 7 ft 8 in tall, 5 ft 11 in wide; standing heights from floor: eyes 7 ft 2 in, shoulders 6 ft 3 in, chest 5 ft 6 in, navel 4 ft 7 in, knees 2 ft 2 in';
    const config={version:2,compactStanding:true,playerStanding:{form:'anthro',crown:60,eyes:56,width:15,depth:9}};
    const out=augmentStandingRow(row,config);
    assert.match(out,/standing player eyes: 1 in above navel, 10 in below chest/);
    assert.match(out,/standing player crown: 5 in above navel, 6 in below chest/);
    assert.match(out,/standing NPC eyes minus player eyes=30 in/);
    assert.match(out,/standing height difference NPC minus player=32 in/);
});

test('live geometry resolves a unique short state name and separates center distance from envelope gap',()=>{
    const profiles=new Map([['Example Person',{}],['Other Person',{}],['Other Name',{}]]);
    assert.equal(resolveProfileName('Example',profiles),'Example Person');
    assert.equal(resolveProfileName('EXAMPLE PERSON',profiles),'Example Person');
    assert.equal(resolveProfileName('Other',profiles),null);
    assert.equal(resolveProfileName('Missing',profiles),null);
    const config={version:2,playerStanding:{form:'anthro',crown:60,eyes:56,width:15,depth:9}};
    const chat=[{mes:'<npc>\nName: Example Person\nBody: anthro red wolf; 7 ft 8 in tall, 5 ft 11 in wide; standing heights from floor: eyes 7 ft 2 in, shoulders 6 ft 3 in, chest 5 ft 6 in, navel 4 ft 7 in, knees 2 ft 2 in\n</npc>\n<state>\nGeometry: Player; posture=standing; room=room; surface=floor; support=0; x=240; y=180; heading=0\nGeometry: Example; posture=standing; room=room; surface=floor; support=0; x=600; y=360; heading=180\n</state>'}];
    const out=geometryContext(chat,'Player',config);
    assert.match(out,/Example: standing/);
    assert.match(out,/horizontal center distance=402.5 in/);
    assert.match(out,/Player crown: 5 in above navel, 6 in below chest/);
    assert.match(out,/eye difference Player minus Example=-30 in/);
    assert.doesNotMatch(out,/geometry unknown/);
});


test('scene planner control tags do not create or modify character requests',()=>{
    const base='One anthro canine freshman aged 21–24.';
    const metadata='\n<scene-task>\nIntroduce the requested roommate. Mention a professor only as an example.\n</scene-task>\n<player-pose>standing; living-room; floor; 0; ?; ?</player-pose>';
    assert.deepEqual(compiled.read(base+metadata),compiled.read(base));
    assert.equal(compiled.read(base+metadata).length,1);
    assert.deepEqual(compiled.read(metadata),[]);
});

test('request tiers can have any names, and the first one is the fallback',()=>{
    const c=compileCast({format:'cast-generator/1',id:'crew',name:'Crew',
        generators:{species:species({'red fox':{anthro:1},'gray wolf':{anthro:1,feral:1}}),name:list(['Example Person']),
            role:list(['deckhand','officer'])},
        requests:{species:'species',maxPeople:4,people:['someone','sailor'],tiers:{officer:['officer','captain']},
            rows:{crew:'Requested {i} (crew): Name: {name} | Default: {species}',officer:'Requested {i} (officer): Name: {name} | Default: {species}'}},
        layout:['Dice',{requests:true}]});
    for(const seed of seeds){
        const rows=requested(c.render(seededRandom(seed),{},{message:'A gray wolf comes aboard. A red fox captain follows him.'}));
        assert.equal(rows.length,2);
        assert.match(rows[0],/^Requested 1 \(crew\)/);
        assert.match(rows[1],/^Requested 2 \(officer\)/);
    }
});

test('a cast can word its own rank-up heading',()=>{
    const c=compileCast({format:'cast-generator/1',id:'rank',name:'Rank',
        generators:{superImpactMaximum:list(['2/6']),breedDisplaceMaximum:list(['heavy'])},
        rowResolution:{version:1,rankUp:{trigger:'\\bascends\\b',tiers:['Maximum'],heading:'[ASCENSION ROLLS]'}},
        layout:['Dice']});
    const out=c.render(seededRandom('x'),{},{message:'He ascends.'});
    assert.match(out,/^\[ASCENSION ROLLS\]$/m);
    assert.doesNotMatch(out,/RANK-UP/);
});

test('supernatural field labels can be named by the cast',()=>{
    const traits={'gray wolf':['steady','loyal','watchful','stubborn','warm']};
    const c=compileCast({format:'cast-generator/1',id:'fae',name:'Fae',
        generators:{species:species({'gray wolf':{anthro:1}}),nature:list(['4/6 — moderate'])},
        rowResolution:{version:1,speciesTraits:traits,supernaturalFields:['Fae touch'],supernaturalTraits:{Seelie:['bright','proud','fickle','gracious','cruel']}},
        layout:['Dice',{repeat:1,item:'Student {i}: Name: X | Default: {species} | Breed nature: {nature} | Fae touch: [Seelie; Fae nature: 3/6 — faint; Breed displacement: partial.]'}]});
    const out=c.render(seededRandom('y'),{},{message:''});
    assert.match(out,/Fae nature: 3\/6 — faint \([^)]+\); Breed displacement: partial/);
    assert.match(out,/Breed nature: 4\/6 — moderate \(/);
});

test('a fits part can use a ladder named by the cast',()=>{
    const c=compileCast({format:'cast-generator/1',id:'grip',name:'Grip',player:{height:5,weight:100},
        ladders:{grip:[[0.18,'closes around his forearm'],[1e9,'closes around his upper arm']]},
        generators:{size:list(['5,000 lb, 8 ft 0 in tall, 6 ft 0 in wide']),
            body:{type:'body',source:'size',fits:{label:'next to {player}',parts:[
                {part:'hands',takes:'cover',plural:true,size:{height:0.125}},
                {part:'one hand',takes:'cover',size:{height:0.125},ladder:'grip'}]}}},
        layout:['{body}']});
    const out=c.render(seededRandom('g'),{player:'Pat'},{message:''});
    assert.match(out,/hands cover his head, one hand closes around his upper arm$/);
});

test('a fits size can add several measures together',()=>{
    const cfg=fixture();
    cfg.player={height:5,weight:100};
    cfg.ladders={sit:[[0.5,'covers him to the waist'],[1,'covers him to the knees'],[1000000,'covers all of him']]};
    cfg.generators.sized={type:'list',items:['4,000 lb, 6 ft 10 in tall, 4 ft 4 in wide, hand 10 in long']};
    cfg.generators.bodyShape={type:'body',fits:{label:'next to {player}',parts:[{part:'sitting on his face',takes:'cover',ladder:'sit',size:{height:0.36,width:0.15}}]}};
    cfg.generators.body={type:'body',like:'bodyShape',source:'sized'};
    cfg.layout.push('Body: {body}');
    const out=compileCast(cfg).render(seededRandom('sum'),{player:'Player'},{message:''});
    // 6.83 ft x 0.36 + 4.33 ft x 0.15 = 3.11 ft, against 5 ft: between the waist and the knees
    assert.match(out,/sitting on his face covers him to the knees/);
    const bad=fixture();
    bad.generators.bodyShape={type:'body',fits:{parts:[{part:'x',takes:'cover',size:{height:0.3,girth:0.1}}]}};
    bad.generators.body={type:'body',like:'bodyShape',source:'name'};
    assert.throws(()=>compileCast(bad),/must be like/);
});

test('a nature can be rolled as a trait count or as one very strong trait',()=>{
    const base=['steady','loyal','watchful','stubborn','warm'];
    const alignment=['bright','proud','fickle','gracious','cruel'];
    const make=(nature,superNature)=>compileCast({format:'cast-generator/1',id:'counts',name:'Counts',
        generators:{species:species({'gray wolf':{anthro:1}}),nature:list([nature])},
        rowResolution:{version:1,speciesTraits:{'gray wolf':base},supernaturalTraits:{Seelie:alignment}},
        layout:['Dice',{repeat:1,item:'Student {i}: Name: X | Default: {species} | Breed nature: {nature}'+(superNature?' | Hellhound: [Seelie; Hellhound nature: '+superNature+'; Breed displacement: unchanged.]':'')}]});
    const kws=out=>out.match(/Breed nature: [^(|]+\(([^)]*)\)/)[1].split(', ');
    for (const n of [1,2,3,4]) {
        const out=make(n+(n===1?' trait':' traits')).render(seededRandom('c'+n),{},{message:''});
        assert.equal(kws(out).length,n);
        assert.ok(kws(out).every(k=>base.includes(k)));
    }
    assert.deepEqual(kws(make('all 5 traits').render(seededRandom('a'),{},{message:''})),base);
    const strong=make('1 very strong trait').render(seededRandom('s'),{},{message:''});
    assert.match(strong,/Breed nature: 1 very strong trait \(\w+\)/);
    const both=make('2 traits','3 traits').render(seededRandom('h'),{},{message:''});
    assert.match(both,/Hellhound nature: 3 traits \((?:[\w ()]+, ){2}[\w ()]+\); Breed displacement: unchanged \(base breed coexists in full\)\./);
    assert.equal(kws(both).length,2);
});

test('a generator rolled once per row can steer a switch, so a body follows the standing',()=>{
    const c=compileCast({format:'cast-generator/1',id:'grad',name:'Grad',
        generators:{
            standingAge:{type:'list',once:'line',items:['freshman, age 21','4th-year doctoral student, age 30','6th-year doctoral student, age 33']},
            ugWeight:list(['1,000']), g4Weight:list(['4,000']), g56Weight:list(['9,000']),
            weight:{type:'switch',on:'standingAge',cases:[['^4th-year doctoral','{g4Weight}'],['^(?:5th|6th)-year doctoral','{g56Weight}']],default:'{ugWeight}'},
        },
        layout:[{repeat:40,item:'Student {i}: {weight} lb | Standing & Age: {standingAge}'}]});
    const out=c.render(seededRandom('w'),{},{message:''});
    const rows=out.split('\n');
    assert.equal(rows.length,40);
    for (const r of rows) {
        const w=r.match(/: ([\d,]+) lb/)[1];
        if (/freshman/.test(r)) assert.equal(w,'1,000');
        if (/4th-year/.test(r)) assert.equal(w,'4,000');
        if (/6th-year/.test(r)) assert.equal(w,'9,000');
    }
    assert.ok(new Set(rows.map(r=>r.match(/Standing & Age: ([^,]+)/)[1])).size>1, 'each row rolls its own standing');
    assert.throws(()=>compileCast({format:'cast-generator/1',id:'bad',generators:{a:list(['x']),s:{type:'switch',on:'nope',cases:[],default:''}},layout:['{s}']}),/on must name a generator/);
});
