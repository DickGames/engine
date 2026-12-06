// Verified immutable bytes. A base reservation protects scenes and distant
// geometry from detail churn. Either tier can borrow all unused capacity.
export function districtCache(limit=0,reserve=0,isBase=()=>false){
  if(!Number.isSafeInteger(reserve)||reserve<0||reserve>limit)
    throw RangeError("Invalid district base reservation");
  const base=new Map(),other=new Map();
  const tier=key=>reserve&&isBase(key)?base:other;
  let budget=0,bytes=0,baseBytes=0,hits=0,evictions=0;
  function trim(){
    while(bytes>budget){
      const first=base.keys().next().value;
      const dropBase=base.size&&(!other.size||baseBytes-base.get(first).byteLength>=reserve);
      const entries=dropBase?base:other;
      const key=entries.keys().next().value;
      const size=entries.get(key).byteLength;
      bytes-=size;
      if(dropBase)baseBytes-=size;
      entries.delete(key);
      evictions++;
    }
  }
  function resize(value){
    if(!Number.isSafeInteger(value)||value<0)throw RangeError("Invalid district cache size");
    budget=value;
    trim();
  }
  resize(limit);
  function remember(key,data){
    const entries=tier(key);
    if(!data.byteLength||data.byteLength>budget||entries.has(key))return;
    entries.set(key,data);
    bytes+=data.byteLength;
    if(entries===base)baseBytes+=data.byteLength;
    trim();
  }
  function recall(key){
    const entries=tier(key),data=entries.get(key);
    if(data){
      entries.delete(key);
      entries.set(key,data);
      hits++;
    }
    return data;
  }
  return {remember,recall,resize,has:key=>tier(key).has(key),
    get stats(){return {budget,bytes,entries:base.size+other.size,hits,evictions,
      ...(reserve?{reserve,baseBytes}:{})}}};
}
