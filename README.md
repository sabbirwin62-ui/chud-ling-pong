# চুদ লিং পং — লাইভ ওয়েবসাইট স্টার্টার

এটি একটি deployable starter project: Node.js + Express + PostgreSQL। এটি নিজে থেকে কোনো হোস্টিং অ্যাকাউন্টে প্রকাশিত হয়নি; ডোমেইন, PostgreSQL এবং hosting provider-এ আপনার অ্যাকাউন্ট লাগবে।

## অন্তর্ভুক্ত
- Email registration/login, bcrypt password hashing, server-side sessions
- PostgreSQL schema ও persistent session store
- User dashboard, task claim (একই task একবার), ledger balance
- Referral code tracking (কোড সংরক্ষণ হয়; কমিশন নীতিমালা/অ্যান্টি-ফ্রড যাচাই ছাড়া স্বয়ংক্রিয় কমিশন দেওয়া হয় না)
- Withdrawal request queue (feature flag দিয়ে ডিফল্টে বন্ধ)
- Admin overview, task creation, withdrawal review
- Basic rate limiting, Helmet headers, input validation

## স্থানীয়ভাবে চালানো
1. Node.js 20+ এবং PostgreSQL 14+ ইনস্টল করুন।
2. একটি PostgreSQL database তৈরি করুন।
3. `.env.example` কপি করে `.env` বানান এবং `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` পূরণ করুন।
4. `npm install`
5. `npm start`
6. ব্রাউজারে `http://localhost:3000` খুলুন।

প্রথম চালু হলে schema তৈরি হবে এবং `.env`-এর admin email/password দিয়ে admin user seed হবে। Admin password প্রথমবার তৈরি হওয়ার পর বদলাতে হলে database-এ password hash আপডেটের জন্য নিরাপদ password-reset ব্যবস্থা যোগ করুন; `.env`-এ password বদলালেই বিদ্যমান admin password বদলাবে না।

## Production deploy checklist
- Managed PostgreSQL ব্যবহার করুন; database backup ও restore পরীক্ষা করুন।
- Hosting-এ environment variables সেট করুন। `.env` কখনো GitHub-এ আপলোড করবেন না।
- `NODE_ENV=production`, `COOKIE_SECURE=true`, শক্তিশালী random `SESSION_SECRET` সেট করুন।
- HTTPS ও নিজস্ব domain চালু করুন।
- `PAYOUTS_ENABLED=false` রাখুন যতক্ষণ না bKash/Nagad-এর অনুমোদিত merchant account, official API credentials, callback/webhook signature verification, idempotency এবং reconciliation যুক্ত ও পরীক্ষা করা হয়।
- Admin password অনন্য ও শক্তিশালী রাখুন; MFA, password reset, audit log, CSRF protection, email verification এবং monitoring যোগ করুন।
- Privacy policy, terms, refund/dispute policy, eligibility, task verification এবং স্থানীয় আইন/কর/ভোক্তা সুরক্ষা যাচাই করুন।
- কোনো user deposit, guaranteed return, pyramid-style referral reward বা অননুমোদিত investment scheme চালু করবেন না।

## গুরুত্বপূর্ণ সীমাবদ্ধতা
এই starter-এ live payment gateway integration নেই। Admin "approved" মানে শুধু review status; এটি টাকা পাঠায় না। `PAYOUTS_ENABLED=true` করলে শুধু withdrawal request endpoint খোলে, payment provider-এ টাকা পাঠানোর integration নিজে থেকে তৈরি হয় না। Merchant credentials ও provider approval ছাড়া এই flag চালু করবেন না।

Referral tracking আছে, কিন্তু referral commission স্বয়ংক্রিয়ভাবে দেওয়া হয়নি। বাস্তব কমিশন চালুর আগে বৈধ business model, পরিষ্কার শর্ত, referred user-এর genuine activity verification, fraud prevention ও ledger transaction design দরকার।

## API সংক্ষিপ্ত তালিকা
- `POST /api/register`, `POST /api/login`, `POST /api/logout`
- `GET /api/me`, `GET /api/tasks`, `POST /api/tasks/:id/claim`
- `POST /api/withdrawals`
- Admin: `GET /api/admin/overview`, `POST /api/admin/tasks`, `PATCH /api/admin/tasks/:id`, `GET /api/admin/withdrawals`, `POST /api/admin/withdrawals/:id/review`

## Before public launch
এটি একটি starter/MVP, independent security review ও real-world testing ছাড়া production-ready বলা যাবে না। Payment, KYC (যদি প্রযোজ্য), abuse prevention, customer support, legal review এবং operational monitoring সম্পন্ন করুন।
