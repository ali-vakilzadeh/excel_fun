# PortableEDMS 2 – social posts

Links used below:

- Preview: https://raw.githack.com/ali-vakilzadeh/excel_fun/main/portable-edms2/preview.html
  (if GitHub Pages is enabled for the repo: https://ali-vakilzadeh.github.io/excel_fun/portable-edms2/preview.html)
- Install guide: https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2#2-host-pc-setup
- Source: https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2

## English

📂 PortableEDMS 2: document control for one project, on one office PC

On an engineering project, tracking vendor documents usually means a shared spreadsheet, a lot of e-mail and the question "where is this drawing now?" PortableEDMS 2 is a small open-source system that answers it.

What it does:
• One Windows PC runs the server. Everyone else uses a browser, with nothing to install.
• Six roles each get their own dashboard: vendor, review agent, client, document controller, viewer and sys admin. Users log in with their name and a 4-digit PIN.
• Vendors send transmittals with their files attached. The server checks every file by its content (PDF, DWG, DOCX, XLSX, PPTX) and refuses files with macros.
• The review agent and the client review in parallel, and approvals carry forward to the next revision.
• Vendor privacy is enforced by the server: a vendor sees only its own company's documents, and sees comments only after the document controller forwards them.
• The MDL is imported in one go. The register has filters, saved views and CSV export.
• Progress is weighted by man-hours, using a percentage per stage that you set yourself, and shown with a monthly progress line.
• An activity log records who did what, and a daily snapshot can be restored with one click.

Built on PocketBase (a single program file) and plain JavaScript: no build step, no npm dependencies, no cloud.

▶ Click through the screens (demo data):
https://raw.githack.com/ali-vakilzadeh/excel_fun/main/portable-edms2/preview.html

🛠 Install guide:
https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2#2-host-pc-setup

💻 Source:
https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2

#DocumentControl #EDMS #EngineeringProjects #ProjectControls #OpenSource

## فارسی

📂 کنترل مدارک یک پروژه با PortableEDMS 2، روی یک کامپیوتر در شبکهٔ دفتر

در پروژه‌های مهندسی، پیگیری مدارک سازندگان معمولاً یعنی یک فایل اکسل مشترک، انبوهی ایمیل و این پرسش همیشگی: «این نقشه الان دست کیست؟» PortableEDMS 2 سامانه‌ای کوچک و متن‌باز برای پاسخ به همین پرسش است.

امکانات:
• سرور روی یک کامپیوتر ویندوزی در شبکهٔ داخلی اجرا می‌شود؛ بقیه فقط با مرورگر کار می‌کنند و نصب هیچ برنامه‌ای لازم نیست.
• شش نقش، هر کدام با داشبورد خودش: سازنده، مشاور، کارفرما، کنترل مدارک، بیننده و مدیر سیستم. ورود با نام کاربری و رمز ۴ رقمی.
• سازنده ترنسمیتال را همراه فایل‌ها ارسال می‌کند. سرور هر فایل را از روی محتوایش بررسی می‌کند (PDF، DWG، DOCX، XLSX و PPTX) و فایل‌های دارای ماکرو را نمی‌پذیرد.
• مشاور و کارفرما به‌طور موازی بررسی می‌کنند و تأییدها به ویرایش بعدی منتقل می‌شوند.
• حریم سازنده در خود سرور حفظ می‌شود: هر سازنده فقط مدارک شرکت خودش را می‌بیند و کامنت‌ها را تنها پس از ارسال توسط کنترل مدارک.
• ورود یک‌بارهٔ فهرست مدارک پروژه (MDL)، رجیستر با فیلتر، نماهای ذخیره‌شده و خروجی CSV.
• پیشرفت وزنی بر اساس نفر-ساعت، با درصد قابل تنظیم برای هر مرحله و نمودار ماهانهٔ پیشرفت.
• گزارش کامل فعالیت‌ها، و نسخهٔ پشتیبان روزانه که با یک کلیک بازگردانده می‌شود.

ساخته‌شده با PocketBase (فقط یک فایل اجرایی) و جاوااسکریپت ساده؛ بدون مرحلهٔ build، بدون وابستگی npm و بدون سرویس ابری.

▶ پیش‌نمایش قابل کلیک (با داده‌های نمونه):
https://raw.githack.com/ali-vakilzadeh/excel_fun/main/portable-edms2/preview.html

🛠 راهنمای نصب:
https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2#2-host-pc-setup

💻 کد منبع:
https://github.com/ali-vakilzadeh/excel_fun/tree/main/portable-edms2

#کنترل_مدارک #مدیریت_پروژه #مهندسی #متن_باز #DocumentControl #EDMS
