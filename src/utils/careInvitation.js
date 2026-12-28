export const KEY='renalsync-care-invitation';
export function captureCareInvitation(){
 const id=window.location.hash.match(/^#care-invite\/([0-9a-f-]{36})$/i)?.[1];
 try{if(id)sessionStorage.setItem(KEY,id);return id||sessionStorage.getItem(KEY);}catch{return id;}
}
