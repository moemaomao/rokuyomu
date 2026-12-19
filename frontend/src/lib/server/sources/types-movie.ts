export interface MovieTitle {
	id: string;
	sourceId: string;
	kind: 'movie';
	title: string;
	altTitles?: string[];
	cover?: string;
	banner?: string;
	description?: string;
	genres?: string[];
	year?: number;
	status?: string;
	duration?: number;
	rating?: number;
	servers?: MovieServer[];
	streams?: MovieStream[];
}

export interface MovieServer {
	id: string;
	name: string;
	supportsDub?: boolean;
}

export interface MovieStream {
	serverId: string;
	serverName: string;
	type: 'sub' | 'dub' | 'raw';
	quality?: string;
	url: string;
	embedUrl?: string;
}

export interface IMovieSource {
	id: string;
	name: string;
	kind: 'movie';
	supportsSearch: boolean;
	supportsLatest: boolean;
	supportsDownload?: boolean;
	latest(page?: number): Promise<MovieTitle[]>;
	search(query: string, page?: number): Promise<MovieTitle[]>;
	detail(id: string): Promise<MovieTitle>;
	streams?(id: string): Promise<MovieStream[]>;
}
