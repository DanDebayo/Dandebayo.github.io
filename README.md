# dandebayo.github.io

My portfolio site, served by GitHub Pages at https://dandebayo.github.io

Plain HTML, one stylesheet and one script. No build step: edit the files and push.

* `index.html`, `projects.html`, `resume.html`: the three pages
* `css/site.css`: all the styles, including the print layout for the resume
* `js/viewport.js`: the live WebGL viewport on the home page. A fragment shader raymarches five spheres blended with a smooth minimum, with Lit, Normals, Depth and Steps views, measured frame time, dynamic resolution and an axis gizmo. If WebGL is off it shows `images/render-still.jpg` instead, and it shows a still frame for anyone with reduced motion turned on.
* `DanielAdebayoResume.pdf`: printed from `resume.html` (open it in Chrome, print, save as PDF, margins Default)
* `images/og.jpg`: the preview image shown when the link is shared
* `fonts/`: Archivo and Martian Mono, both under the SIL Open Font License
