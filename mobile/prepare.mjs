import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'

const www = new URL('./www/', import.meta.url)
await rm(www, { force:true, recursive:true })
await mkdir(www)
await cp(new URL('../public/', import.meta.url), www, {
  recursive:true,
  filter: source => !/(?:^|\/)(?:queue|sw\.js)(?:\/|$)/.test(source)
})
const index = new URL('index.html', www)
const html = await readFile(index, 'utf8')
await writeFile(index, html.replace(/<script>\s*[^<]*?static\.ads-twitter\.com\/uwt\.js.*?<\/script>/s, ''))
