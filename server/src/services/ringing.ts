import { randomUUID } from "node:crypto";

type Ring = { key:string; until:number; decline:()=>void; cancel:()=>void };
const rings = new Map<string,Ring>();

export function ring(id:string, user:string, decline:()=>void, cancel:()=>void) {
  const key = JSON.stringify([id,user]);
  const ticket = randomUUID();
  const until = Date.now()+45000;
  rings.set(ticket,{key,until,decline,cancel});
  setTimeout(()=>stopRing(id,user,ticket),45000).unref();
  return {ticket, expires:String(until)};
}

export function stopRing(id:string,user:string,only?:string) {
  for(const [ticket,r] of rings) {
    if(r.key !== JSON.stringify([id,user]) || (only && ticket!==only)) continue;
    rings.delete(ticket);
    r.cancel();
  }
}

export function checkRing(ticket:string, decline:boolean) {
  const r = rings.get(ticket);
  if(!r || Date.now()>=r.until) return 0;
  if(decline) r.decline();
  return Math.max(0,r.until-Date.now());
}
