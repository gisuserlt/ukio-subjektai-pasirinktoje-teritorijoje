export default async function install(app) {
  const intl = await app.import('esri/intl');
  const previousLocale = intl.getLocale();
  const previousLanguage = document.documentElement.lang;
  intl.setLocale('lt');
  document.documentElement.lang = 'lt';
  app.onCleanup(() => { intl.setLocale(previousLocale); document.documentElement.lang = previousLanguage; });
  const [SketchViewModel, GraphicsLayer, Graphic, areaOperator] = await Promise.all([
    app.import('esri/widgets/Sketch/SketchViewModel'),
    app.import('esri/layers/GraphicsLayer'),
    app.import('esri/Graphic'),
    app.import('esri/geometry/operators/geodeticAreaOperator')
  ]);
  const layer = app.layers[app.config.layerId];
  app.assert(layer?.type === 'feature', 'Veikiančių ūkio subjektų sluoksnis nepasiekiamas.');
  await layer.load();
  await areaOperator.load();
  const mount = app.getMount('territory-analysis');
  const root = document.createElement('div');
  root.style.cssText = 'display:grid;gap:var(--app-gap);min-width:0;';
  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
  const draw = document.createElement('calcite-button');
  draw.id = 'draw-territory'; draw.textContent = 'Braižyti teritoriją'; draw.setAttribute('icon-start','pencil');
  const clear = document.createElement('calcite-button');
  clear.id = 'clear-territory'; clear.textContent = 'Išvalyti'; clear.setAttribute('appearance','outline'); clear.setAttribute('icon-start','trash'); clear.disabled = false;
  controls.append(draw, clear);
  const status = document.createElement('p');
  status.setAttribute('role','status'); status.style.cssText = 'margin:0;color:var(--app-text-muted);';
  status.textContent = 'Nubraižykite daugiakampį žemėlapyje. Baigę dukart spustelėkite arba paspauskite Enter.';
  const metrics = document.createElement('div');
  metrics.id = 'territory-metrics'; metrics.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;';
  const values = {};
  for (const [key,label] of [['entities','Veikiantys ūkio subjektai'],['activities','Skirtingos EVRK klasės'],['area','Teritorijos plotas (km²)'],['density','Ūkio subjektai / km²']]) {
    const card=document.createElement('div'); card.style.cssText='background:var(--app-surface-raised);border:1px solid var(--app-border);padding:12px;min-width:0;';
    const figure=document.createElement('div'); figure.style.cssText='font-size:23px;font-weight:700;line-height:1.2;color:var(--app-accent);font-variant-numeric:tabular-nums;'; figure.textContent='—';
    const caption=document.createElement('div'); caption.style.cssText='color:var(--app-text-muted);font-size:12px;'; caption.textContent=label;
    card.append(figure,caption);metrics.append(card); values[key]=figure;
  }
  const heading=document.createElement('div'); heading.textContent='5 vyraujančios EVRK veiklos'; heading.style.cssText='font-weight:650;border-bottom:1px solid var(--app-border);padding:8px 0 4px;';
  const ranking=document.createElement('div'); ranking.id='territory-ranking'; ranking.style.cssText='display:grid;gap:8px;min-width:0;';
  const note=document.createElement('p');note.style.cssText='font-size:12px;color:var(--app-text-muted);margin:0;';note.textContent='Veiklos skaičiuojamos pagal EVRK klases. Ūkio subjektai be klasės kodo įtraukiami į bendrą skaičių, bet ne į veiklų sąrašą.';
  root.append(controls,status,metrics,heading,ranking,note);mount.replaceChildren(root);
  const shapeLayer=new GraphicsLayer({id:'territory-sketch-runtime',title:'Pasirinkta teritorija',listMode:'hide'});
  app.map.add(shapeLayer);
  const sketch=new SketchViewModel({view:app.view,layer:shapeLayer,creationMode:'single',updateOnGraphicClick:false,polygonSymbol:{type:'simple-fill',color:[171,47,115,0.13],outline:{color:[171,47,115,1],width:2}}});
  let generation=0;
  let current=null;
  const numeric=new Intl.NumberFormat('lt-LT',{maximumFractionDigits:2});
  function reset(){for(const el of Object.values(values))el.textContent='—';ranking.replaceChildren();}
  function rankRows(rows, total){
    ranking.replaceChildren();
    if(!rows.length){const empty=document.createElement('p');empty.textContent='Šioje teritorijoje nėra ūkio subjektų su nurodyta EVRK klase.';ranking.append(empty);return;}
    for(const [index,row] of rows.entries()){
      const line=document.createElement('div');line.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:baseline;min-width:0;';
      const name=document.createElement('span');name.style.cssText='min-width:0;overflow-wrap:anywhere;';name.textContent=`${index+1}. ${row.code} · ${row.title || 'EVRK klasė be pavadinimo'}`;
      const count=document.createElement('strong');count.style.cssText='white-space:nowrap;font-variant-numeric:tabular-nums;';count.textContent=`${numeric.format(row.count)} (${numeric.format(total ? 100*row.count/total : 0)}%)`;
      const bar=document.createElement('div');bar.style.cssText='grid-column:1 / -1;height:5px;background:var(--app-border-subtle);';
      const fill=document.createElement('div');fill.style.cssText=`height:100%;background:var(--app-series-1);width:${Math.min(100,100*row.count/rows[0].count)}%;`;
      bar.append(fill);line.append(name,count,bar);ranking.append(line);
    }
  }
  async function analyze({geometry}){
    if(geometry?.type!=='polygon') throw new Error('Reikia nubraižyti daugiakampį.');
    const mine=++generation;
    reset();status.textContent='Skaičiuojami pasirinktos teritorijos rodikliai…';
    try {
      const area=Math.abs(areaOperator.execute(geometry,{unit:'square-kilometers'}));
      if(!Number.isFinite(area)||area<=0) throw new Error('Daugiakampio plotas lygus nuliui. Nubraižykite didesnę teritoriją.');
      const base=layer.createQuery();base.geometry=geometry;base.spatialRelationship='intersects';base.returnGeometry=false;
      const count=await layer.queryFeatureCount(base);
      const grouped=layer.createQuery();grouped.geometry=geometry;grouped.spatialRelationship='intersects';grouped.returnGeometry=false;
      grouped.groupByFieldsForStatistics=[app.config.codeField,app.config.titleField];
      grouped.outStatistics=[{statisticType:'count',onStatisticField:layer.objectIdField,outStatisticFieldName:'entity_count'}];
      grouped.orderByFields=[app.config.codeField+' ASC',app.config.titleField+' ASC'];
      grouped.num=2000;
      const groups=new Map();
      for(let page=0;page<100;page++){
        grouped.start=page*2000;
        const response=await layer.queryFeatures(grouped);
        if(mine!==generation) return {superseded:true};
        for(const feature of response.features){
          const a=feature.attributes;
          const code=String(a[app.config.codeField]??'').trim();if(!code)continue;
          const existing=groups.get(code)||{code,title:'',count:0};
          existing.count+=Number(a.entity_count)||0;
          existing.title=existing.title||String(a[app.config.titleField]??'').trim();
          groups.set(code,existing);
        }
        if(response.features.length<2000 && !response.exceededTransferLimit)break;
        if(page===99)throw new Error('Per daug EVRK grupių, kad būtų galima sudaryti išsamų sąrašą.');
      }
      if(mine!==generation)return {superseded:true};
      const ranked=[...groups.values()].sort((a,b)=>b.count-a.count||a.code.localeCompare(b.code));
      values.entities.textContent=numeric.format(count);
      values.activities.textContent=numeric.format(groups.size);
      values.area.textContent=numeric.format(area);
      values.density.textContent=numeric.format(count/area);
      rankRows(ranked.slice(0,5),count);
      status.textContent='Apskaičiuota pasirinktoje teritorijoje · 2026 m. veikiantys ūkio subjektai';
      return {entities:count,uniqueEvrkClasses:groups.size,areaKm2:area,densityPerKm2:count/area,topFive:ranked.slice(0,5).map(({code,count})=>({code,count}))};
    }catch(error){if(mine===generation){reset();status.textContent='Nepavyko apskaičiuoti: '+(error?.message||String(error));}throw error;}
  }
  const action=app.actions.register('analyze-territory',analyze);
  const created=sketch.on('create',event=>{if(event.state==='complete'&&event.graphic?.geometry){current=event.graphic;void analyze({geometry:current.geometry}).catch(error=>app.reportError(error));}});
  const onDraw=()=>{sketch.cancel();shapeLayer.removeAll();current=null;generation++;reset();status.textContent='Spustelėkite žemėlapyje viršūnes; baigę dukart spustelėkite arba paspauskite Enter.';void sketch.create('polygon');};
  const onClear=()=>{sketch.cancel();shapeLayer.removeAll();current=null;generation++;reset();status.textContent='Nubraižykite daugiakampį žemėlapyje. Baigę dukart spustelėkite arba paspauskite Enter.';};
  draw.addEventListener('click',onDraw);clear.addEventListener('click',onClear);
  app.onCleanup(()=>{generation++;draw.removeEventListener('click',onDraw);clear.removeEventListener('click',onClear);created.remove();action.remove();sketch.cancel();sketch.destroy();app.map.remove(shapeLayer);mount.replaceChildren();});
}