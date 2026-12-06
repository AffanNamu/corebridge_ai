# ARO 3D: additional terms of use

> **Status: draft for the owner and a lawyer.** These terms must be published where users accept ARO AI's terms of service,
> before ARO 3D leaves preview. The provider's registered legal name, confirmed by the owner, is "Nassara CoreTech Ventures".

These terms apply to ARO 3D 1.0 (the 3D Studio, and 3D models made from chat). They add to ARO AI's terms of service.

## 1. Who provides the service

ARO 3D is provided by **Nassara CoreTech Ventures** (ARO Group).

ARO 3D 1.0 is built on open models. ARO's game-ready pipeline runs **TripoSG** (by VAST-AI). Parts of TripoSG are adapted from:
* Tencent Hunyuan FlashVDM, under the Tencent Hunyuan FlashVDM Community License Agreement;
* Tencent HunyuanDiT, under the Tencent Hunyuan Community License.

**Tencent is not affiliated with, and does not sponsor or endorse, ARO AI, ARO Group or this service.**

A copy of the FlashVDM licence is in [`licenses/TENCENT_HUNYUAN_FLASHVDM_COMMUNITY_LICENSE.txt`](licenses/TENCENT_HUNYUAN_FLASHVDM_COMMUNITY_LICENSE.txt).
Notice: "Tencent Hunyuan FlashVDM is licensed under the Tencent Hunyuan FlashVDM Community License Agreement, Copyright © 2025 Tencent.
All Rights Reserved. The trademark rights of "Tencent Hunyuan" are owned by Tencent or its affiliate."

## 2. Where ARO 3D is offered

ARO 3D is **not offered in the European Union, the United Kingdom or South Korea**. You may not use ARO 3D, or use, reproduce,
distribute or display the 3D models it makes, in those places. ARO blocks requests it can tell come from there.

## 3. Use restrictions

These restrictions are part of your agreement with us and we may enforce them:

1. You must use ARO 3D and its outputs in line with applicable laws and regulations, including trade compliance laws.
2. You must follow the Acceptable Use Policy in section 4.
3. **You must not use ARO 3D, or any 3D model or other result it makes, to improve any other AI model** (for example as training
   data).
4. If you pass a model made with ARO 3D to others, you must tell them that it is subject to these use restrictions.

## 4. Acceptable Use Policy (Tencent, last modified November 5, 2024)

The policy below is Tencent's, quoted exactly from Exhibit A of the licence. Tencent may update it.

> Tencent endeavors to promote safe and fair use of its tools and features, including Tencent Hunyuan FlashVDM. You agree not to use Tencent Hunyuan FlashVDM or Model Derivatives:
> 1. Outside the Territory;
> 2. In any way that violates any applicable national, federal, state, local, international or any other law or regulation;
> 3. To harm Yourself or others;
> 4. To repurpose or distribute output from Tencent Hunyuan FlashVDM or any Model Derivatives to harm Yourself or others;
> 5. To override or circumvent the safety guardrails and safeguards We have put in place;
> 6. For the purpose of exploiting, harming or attempting to exploit or harm minors in any way;
> 7. To generate or disseminate verifiably false information and/or content with the purpose of harming others or influencing elections;
> 8. To generate or facilitate false online engagement, including fake reviews and other means of fake online engagement;
> 9. To intentionally defame, disparage or otherwise harass others;
> 10. To generate and/or disseminate malware (including ransomware) or any other content to be used for the purpose of harming electronic systems;
> 11. To generate or disseminate personal identifiable information with the purpose of harming others;
> 12. To generate or disseminate information (including images, code, posts, articles), and place the information in any public context (including –through the use of bot generated tweets), without expressly and conspicuously identifying that the information and/or content is machine generated;
> 13. To impersonate another individual without consent, authorization, or legal right;
> 14. To make high-stakes automated decisions in domains that affect an individual's safety, rights or wellbeing (e.g., law enforcement, migration, medicine/health, management of critical infrastructure, safety components of products, essential services, credit, employment, housing, education, social scoring, or insurance);
> 15. In a manner that violates or disrespects the social ethics and moral standards of other countries or regions;
> 16. To perform, facilitate, threaten, incite, plan, promote or encourage violent extremism or terrorism;
> 17. For any use intended to discriminate against or harm individuals or groups based on protected characteristics or categories, online or offline social behavior or known or predicted personal or personality characteristics;
> 18. To intentionally exploit any of the vulnerabilities of a specific group of persons based on their age, social, physical or mental characteristics, in order to materially distort the behavior of a person pertaining to that group in a manner that causes or is likely to cause that person or another person physical or psychological harm;
> 19. For military purposes;
> 20. To engage in the unauthorized or unlicensed practice of any profession including, but not limited to, financial, legal, medical/health, or other professional practices.

Rule 12 means: when you publish a model made with ARO 3D, say that it is machine-generated. ARO marks every model "Made with ARO 3D"
and records it in the model's details.

## 5. Your models

You own what you make with ARO 3D, as far as the law allows; Tencent claims no rights in outputs. You are responsible for the
photos you upload (you need the right to use them) and for how you use the models. Models are provided "as is": check them before
you rely on them.

## 6. What ARO does to keep these terms (for the team)

| Duty | Where |
|---|---|
| Territory block (EU, UK, South Korea) | `supabase/functions/_shared/territory.ts`, checked on `job_submit`, `plan_approve` and in chat |
| Provider name and "Tencent is not affiliated" | 3D Studio (app and web), `aro3dDisclosure` / `ARO3D_DISCLOSURE` |
| No training of other models on outputs | asset meta `training_allowed: false`; `training/aro_training/export.py` skips plan cards; training never reads Library files |
| Machine-generated label | "Made with ARO 3D" in the viewer, the Library and the asset meta |
| Copy of the licence to recipients | this file and `licenses/` |
| Above 1 million monthly active users: a licence from Tencent (hunyuan3d@tencent.com) | owner, before that scale |
