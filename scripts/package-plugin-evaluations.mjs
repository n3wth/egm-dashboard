import {createHash} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {pathToFileURL} from 'node:url'

const [bundle, destination]=process.argv.slice(2)
if(!bundle || !destination) throw new Error('Usage: node scripts/package-plugin-evaluations.mjs <dashboard.mjs> <private output directory>')

const {html,snapshot,snapshotPath}=await import(pathToFileURL(resolve(bundle)))
const digest=createHash('sha256').update(snapshot).digest('hex')
const file='snapshot.'+digest+'.json'
const meta='<meta name="data-app-local-snapshot" content="'+file+'">'
if(snapshotPath!=='/'+file || !html.includes(meta)) throw new Error('Evaluation HTML and snapshot do not match')

// Pin the private snapshot path even if the viewer changes the document URL.
const htmlWithSnapshot=html.replace(meta,meta.replace(file,'/plugin-evaluations/view/'+file))
await mkdir(destination,{recursive:true,mode:0o700})
await writeFile(join(destination,file),snapshot,{mode:0o600})
await writeFile(join(destination,'index.html'),htmlWithSnapshot,{mode:0o600})
console.log(file)
