import { addDays, localDate } from './expiry-time'
import { localHour } from './reports/zone'

/** One calendar calculation serves the send preview and the Worker scheduler. */
export function reminderSlots(settings:{afterDays:number[];beforeDays:number[]},sentAt:number,zone:string,expiry:{date:string|null;deadlineAt:number|null},policy:{quiet_end:number}){
 const wall=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',minute:'numeric',second:'numeric',hourCycle:'h23'}).formatToParts(sentAt).map(p=>[p.type,p.value]))
 const minute=Number(wall.minute)*60000+Number(wall.second)*1000+sentAt%1000
 const slots=settings.afterDays.map(day=>{const [y,m,d]=addDays(localDate(sentAt,zone),day).split('-').map(Number);return {id:'after:'+day,at:localHour(y,m,d,Number(wall.hour),zone)+minute}})
 if(expiry.date)for(const day of settings.beforeDays){const [y,m,d]=addDays(expiry.deadlineAt===null?expiry.date:localDate(expiry.deadlineAt,zone),-day).split('-').map(Number);slots.push({id:'before:'+expiry.date+':'+day,at:localHour(y,m,d,policy.quiet_end,zone)})}
 return slots.sort((a,b)=>a.at-b.at)
}
/** The days of a schedule set on an offer that is already out which are still to come. */
export function slotsAhead(settings:{afterDays:number[];beforeDays:number[]},sentAt:number,zone:string,expiry:{date:string|null;deadlineAt:number|null},policy:{quiet_end:number},now:number){
 const ahead=new Set(reminderSlots(settings,sentAt,zone,expiry,policy).filter(slot=>slot.at>now&&(expiry.deadlineAt===null||slot.at<expiry.deadlineAt)).map(slot=>slot.id))
 return {count:ahead.size,afterDays:settings.afterDays.filter(day=>ahead.has('after:'+day)),beforeDays:settings.beforeDays.filter(day=>ahead.has(`before:${expiry.date}:${day}`))}
}
type Schedule=[settings:{afterDays:number[];beforeDays:number[];cap:number},sentAt:number,zone:string,expiry:{expiresOn:string|null;deadlineAt:number|null},policy:{quiet_start:number;quiet_end:number},claimed:string[],now:number,taken?:string[]]
/** The reminders still to come: unclaimed, after quiet hours, before the offer closes and within the cap.
 * One letter a day: a day in `taken`, or one that already has a reminder, moves this one to the next. */
export function reminderTimes(...[settings,sentAt,zone,expiry,policy,claimed,now,taken=[]]:Schedule){
 const used=new Set(taken)
 return reminderSlots(settings,sentAt,zone,{date:expiry.expiresOn,deadlineAt:expiry.deadlineAt},policy).filter(slot=>!claimed.includes(slot.id))
  .map(slot=>{
   let at=afterQuietHours(Math.max(slot.at,now),zone,policy)
   while(used.has(localDate(at,zone))){const [y,m,d]=addDays(localDate(at,zone),1).split('-').map(Number);at=afterQuietHours(localHour(y,m,d,0,zone),zone,policy)}
   used.add(localDate(at,zone))
   return {...slot,at}
  }).filter(slot=>expiry.deadlineAt===null||slot.at<expiry.deadlineAt)
  .slice(0,Math.max(0,settings.cap-claimed.length))
}
export const upcomingReminders=(...schedule:Schedule)=>reminderTimes(...schedule).map(slot=>({slot:slot.id,date:localDate(slot.at,schedule[2])}))
export function reminderQuiet(at:number,zone:string,p:{quiet_start:number;quiet_end:number}){const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'numeric',hourCycle:'h23'}).format(at));return p.quiet_start<p.quiet_end?hour>=p.quiet_start&&hour<p.quiet_end:hour>=p.quiet_start||hour<p.quiet_end}
export function afterQuietHours(at:number,zone:string,p:{quiet_start:number;quiet_end:number}){
 if(!reminderQuiet(at,zone,p))return at
 const date=localDate(at,zone),[y,m,d]=date.split('-').map(Number),end=localHour(y,m,d,p.quiet_end,zone)
 if(end>at)return end
 const [ny,nm,nd]=addDays(date,1).split('-').map(Number);return localHour(ny,nm,nd,p.quiet_end,zone)
}
