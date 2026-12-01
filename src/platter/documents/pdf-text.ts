import fontkit from '@pdf-lib/fontkit'
import { PDFDocument, PDFString, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { ProposalDocument } from './blocks'
import { need } from '../model'

type Run = { text: string; font: PDFFont }
const ink = rgb(0.12, 0.16, 0.15)
const muted = rgb(0.38, 0.42, 0.40)
const accent = rgb(0.16, 0.32, 0.26)
const letter: [number, number] = [612, 792]
const margin = 48
const bottom = 64

/** Paginated text with exact font coverage checks, including grapheme-safe URL wrapping. */
export class PdfText {
 private linkTarget?:string
 private page!: PDFPage
 private y = 0
 private pageIndex=-1
 private textX=margin
 private textWidth=letter[0]-margin*2
 private ink=ink
 private accent=accent
 private paper=rgb(1,1,1)
 private size:[number,number]=letter
 private readonly coverage: Set<number>[]
 private readonly choices = new Map<string, PDFFont>()
 private readonly segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

 private constructor(readonly document: PDFDocument, private fonts: PDFFont[], private revision: number, private footer?: string,brand?:ProposalDocument['brand'],paperSize?:string) {
  if(paperSize==='a4')this.size=[595.28,841.89]
  this.textWidth=this.size[0]-margin*2
  const color=(hex:string)=>rgb(...[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255) as [number,number,number]);if(brand){this.ink=color(brand.ink);this.accent=color(brand.accent);this.paper=color(brand.paper)}
  this.coverage = fonts.map(font => new Set(font.getCharacterSet()))
  this.newPage()
 }

 static async create(revision: number, fontBytes: (Uint8Array | ArrayBuffer)[] = [], footer?: string,brand?:ProposalDocument['brand'],paperSize?:string) {
  need(fontBytes.length > 0, 'PDF fonts are unavailable.', 503)
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const fonts: PDFFont[] = []
  for (const bytes of fontBytes) fonts.push(await document.embedFont(bytes, { subset: true }))
  return new PdfText(document, fonts, revision, footer,brand,paperSize)
 }

 private runs(text: string): Run[] {
  const runs: Run[] = []
  for (const { segment } of this.segmenter.segment(text)) {
   let font = this.choices.get(segment)
   if (!font) {
    const points = Array.from(segment, character => character.codePointAt(0)!)
    const index = this.coverage.findIndex(set => points.every(point => set.has(point)))
    need(index >= 0, `PDF font cannot display ${points.map(point => 'U+' + point.toString(16).toUpperCase().padStart(4, '0')).join(' ')}. Supply a font covering this text.`, 422)
    font = this.fonts[index]
    this.choices.set(segment, font)
   }
   const previous = runs.at(-1)
   if (previous?.font === font) previous.text += segment
   else runs.push({ text: segment, font })
  }
  return runs
 }

 private width(text: string, size: number) {
  return this.runs(text).reduce((width, run) => width + run.font.widthOfTextAtSize(run.text, size), 0)
 }

 private draw(text: string, x: number, y: number, size: number, color = ink, link=false) {
  const linkX=x
  for (const run of this.runs(text)) {
   this.page.drawText(run.text, { x, y, size, font: run.font, color })
   x += run.font.widthOfTextAtSize(run.text, size)
  }
  if(this.linkTarget&&link){const annotation=this.document.context.obj({Type:'Annot',Subtype:'Link',Rect:[linkX,y-2,x,y+size],Border:[0,0,0],A:{Type:'Action',S:'URI',URI:PDFString.of(this.linkTarget)}});this.page.node.addAnnot(this.document.context.register(annotation))}
 }

 private newPage() {
  this.pageIndex++
  const existing=this.document.getPages()[this.pageIndex]
  if(existing){this.page=existing;this.y=this.size[1]-margin;return}
  this.page = this.document.addPage(this.size)
  this.page.drawRectangle({x:0,y:0,width:this.size[0],height:this.size[1],color:this.paper})
  this.page.drawLine({ start: { x: margin, y: 48 }, end: { x: this.size[0] - margin, y: 48 }, thickness: 0.6, color: rgb(0.8, 0.83, 0.81) })
  this.draw(this.footer??`Not signed, revision ${this.revision}`, margin, 32, 9, this.ink)
  this.draw(`Page ${this.document.getPageCount()}`, this.size[0] - margin - 48, 32, 9, this.ink)
  this.y = this.size[1] - margin
 }

 private room(height: number) {
  if (this.y - height < bottom) this.newPage()
 }

 gap(height = 10) {
  this.y = Math.max(bottom, this.y - height)
 }

 async image(bytes:Uint8Array,maxHeight=320){const image=bytes[0]===137?await this.document.embedPng(bytes):await this.document.embedJpg(bytes);const scale=Math.min((this.size[0]-margin*2)/image.width,maxHeight/image.height,1),width=image.width*scale,height=image.height*scale;this.room(height+12);this.y-=height;this.page.drawImage(image,{x:margin,y:this.y,width,height});this.gap(12)}

 columns(left:string,right:string){
  const start=this.pageIndex,startY=this.y
  this.textWidth=(this.size[0]-margin*2-24)/2
  this.text(left)
  const leftEnd=this.pageIndex,leftY=this.y
  this.pageIndex=start;this.page=this.document.getPages()[start];this.y=startY;this.textX=margin+this.textWidth+24
  this.text(right)
  const rightEnd=this.pageIndex,rightY=this.y,end=Math.max(leftEnd,rightEnd)
  this.pageIndex=end;this.page=this.document.getPages()[end];this.y=leftEnd===rightEnd?Math.min(leftY,rightY):end===leftEnd?leftY:rightY
  this.textX=margin;this.textWidth=this.size[0]-margin*2;this.gap()
 }

 link(url:string){this.linkTarget=url;try{this.text(url)}finally{this.linkTarget=undefined}}
 pageBreak(){this.newPage()}

 heading(text: string) {
  this.room(48)
  this.gap(12)
  this.text(text, 13, this.accent)
  this.gap(3)
 }

 // Client filenames can contain characters outside the installed font coverage.
 textWithCodePointFallback(text: string) {
  let printable = ''
  for (const { segment } of this.segmenter.segment(text)) {
   const points = Array.from(segment, character => character.codePointAt(0)!)
   printable += this.coverage.some(set => points.every(point => set.has(point)))
    ? segment : points.map(point => '[U+' + point.toString(16).toUpperCase() + ']').join('')
  }
  this.text(printable)
 }

 text(value: string, size = 10.5, color = this.ink) {
  // Tabs and line endings keep their document meaning; other unsupported
  // characters are rejected by the coverage check rather than substituted.
  const paragraphs = value.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
  const width = this.textWidth
  const leading = Math.max(15, size * 1.45)
  for (const paragraph of paragraphs) {
   const characters = Array.from(this.segmenter.segment(paragraph), entry => entry.segment)
   if (!characters.length) {
    this.room(leading)
    this.y -= leading
    continue
   }
   let start = 0
   while (start < characters.length) {
    // Exponential bounds keep measuring a very long unbroken URL linear in
    // its rendered length instead of repeatedly shaping the entire remainder.
    let fit = 0
    let upper = 1
    const remaining = characters.length - start
    while (upper <= remaining && this.width(characters.slice(start, start + upper).join(''), size) <= width) {
     fit = upper
     upper *= 2
    }
    let low = fit + 1
    let high = Math.min(upper, remaining)
    while (low <= high) {
     const middle = Math.floor((low + high) / 2)
     if (this.width(characters.slice(start, start + middle).join(''), size) <= width) {
      fit = middle
      low = middle + 1
     } else high = middle - 1
    }
    need(fit > 0, 'A PDF text character is wider than the printable page.', 422)
    let end = start + fit
    if (end < characters.length) {
     for (let index = end - 1; index > start; index--) {
      if (/^\s+$/u.test(characters[index])) {
       end = index + 1
       break
      }
     }
    }
    const line = characters.slice(start, end).join('')
    this.room(leading)
    this.y -= leading
    this.draw(line, this.textX, this.y, size, color,true)
    start = end
   }
  }
 }
}
