-- Synthetic demo people. Every name here is invented. PINs are not stored: in demo mode the Worker accepts the published
-- demo PINs (worker/demo.ts) on first sign-in and stores a salted, peppered hash. The sample drives are made by the
-- Worker itself (drive ids are signed), in the first cron run after a deploy and after every reset.
INSERT OR IGNORE INTO users (id, name, created_at) VALUES ('usr_wanjiru', 'Wanjiru Kariuki', 1795000000000);
INSERT OR IGNORE INTO users (id, name, created_at) VALUES ('usr_otieno', 'Otieno Odhiambo', 1795000000000);
INSERT OR IGNORE INTO users (id, name, created_at) VALUES ('usr_achieng', 'Achieng Akinyi', 1795000000000);
INSERT OR IGNORE INTO users (id, name, created_at) VALUES ('usr_kamau', 'Kamau Mwangi', 1795000000000);
INSERT OR IGNORE INTO users (id, name, created_at) VALUES ('usr_nyambura', 'Nyambura Gathoni', 1795000000000);
INSERT OR IGNORE INTO users (id, name, created_at) VALUES ('usr_mutua', 'Mutua Musyoka', 1795000000000);
