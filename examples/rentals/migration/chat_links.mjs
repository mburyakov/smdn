function phoneNumber(value) {
  if(typeof value!=='string'||!/^\+?[\d\s().-]+$/.test(value.trim()))return null;
  let number=value.replace(/\D/g,'');
  if(number.startsWith('00'))number=number.slice(2);
  if(number.length===8)number='357'+number;
  return /^[1-9]\d{6,14}$/.test(number)?number:null;
}
const nameKey=name=>typeof name==='string'?name.trim().toLocaleLowerCase('en'):'';
// Resolve named WhatsApp chats only where a saved contact supplies one unique number.
export function knownWhatsAppContacts(apartments,metadata) {
  const contacts=new Map();
  const add=({name,phone}={})=>{const key=nameKey(name),number=phoneNumber(phone);if(!key||!number)return;if(!contacts.has(key))contacts.set(key,new Set());contacts.get(key).add(number);};
  for(const a of apartments)for(const c of a.contact_associations||[])if(!c.channel||c.channel==='whatsapp')add(c);
  for(const d of metadata.values())add(d.whatsapp_contact);
  return contacts;
}
export function chatLinks(apartment,metadata,contacts=new Map()) {
  const links=new Map(),blocked=new Set(metadata.filter(d=>d.contact_details?.whatsapp_registered===false).map(d=>phoneNumber(d.contact_details.phone)).filter(Boolean));
  const whatsapp=(value,name)=>{
    const number=phoneNumber(value);if(!number||blocked.has(number))return;
    const url=`https://web.whatsapp.com/send?phone=${number}`;
    if(!links.has(url))links.set(url,{channel:'whatsapp',url,contact:name||`+${number}`,phone:number});
  };
  const bazaraki=(value,name)=>{
    try{const u=new URL(value);if(u.protocol!=='https:'||!['www.bazaraki.com','bazaraki.com'].includes(u.hostname)||!/^\/chat\/[a-zA-Z0-9-]+\/?$/.test(u.pathname)||u.username||u.password||u.port)return;
      const url=`https://www.bazaraki.com${u.pathname.replace(/\/$/,'')}/`;
      if(!links.has(url))links.set(url,{channel:'bazaraki',url,contact:name||'Bazaraki'});
    }catch{}
  };
  for(const c of apartment?.contact_associations||[])if(!c.channel||c.channel==='whatsapp')whatsapp(c.phone,c.name);
  for(const d of metadata) {
    if(d.whatsapp_contact)whatsapp(d.whatsapp_contact.phone,d.whatsapp_contact.name);
    if(d.contact_details?.whatsapp_registered===true)whatsapp(d.contact_details.phone,d.seller);
    bazaraki(d.bazaraki_chat_url,d.seller);
  }
  for(const c of apartment?.communication_review?.chats||[]) {
    if(c.channel==='bazaraki'){bazaraki(c.url,c.contact);continue;}
    if(c.channel&&c.channel!=='whatsapp')continue;
    const number=phoneNumber(c.phone)||phoneNumber(c.contact);
    if(number)whatsapp(number,c.contact);
    else{const known=contacts.get(nameKey(c.contact));if(known?.size===1)whatsapp([...known][0],c.contact);}
  }
  return [...links.values()];
}
