CREATE TABLE `todos` (
	`id` int unsigned AUTO_INCREMENT NOT NULL,
	`title` varchar(200) NOT NULL,
	`completed` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
	CONSTRAINT `todos_id` PRIMARY KEY(`id`)
);
