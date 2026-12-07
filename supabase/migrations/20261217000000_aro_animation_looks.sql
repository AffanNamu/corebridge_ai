-- ARO Animation looks (docs/ARO_ANIMATION.md): videos are realistic (real photographed lighting and materials) or
-- cartoon (cel shading and outlines). Realistic frames take about 5-6 times longer to render on the CPU sandbox, so a
-- 20-second realistic video at 30 fps needs up to about 3 hours of rendering: the job deadline goes from 3 to 4 hours.
update public.aro_engines
   set deadline_seconds = 14400,
       description = 'Builds a 3D scene in Blender from your description, realistic or cartoon, animates it with a smooth camera move and renders an MP4 to your Library (Blender EEVEE).'
 where id = 'video.blender';
