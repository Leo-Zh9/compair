#include <bits/stdc++.h>
using namespace std;
struct V{
 float x,y,z;
 V operator+(V b)const{return {x+b.x,y+b.y,z+b.z};}
 V operator-(V b)const{return {x-b.x,y-b.y,z-b.z};}
 V operator*(float k)const{return {x*k,y*k,z*k};}
 float dot(V b)const{return x*b.x+y*b.y+z*b.z;}
 V unit()const{return *this*(1/sqrtf(dot(*this)+1e-12));}
 V cross(V b)const{return {y*b.z-z*b.y,z*b.x-x*b.z,x*b.y-y*b.x};}
};
struct Vert{V p,n;float ao;};
struct Tri{int a,b,c;};
struct Part{int id;vector<Vert>v;vector<Tri>t;};
constexpr int S=1920;
float zbuf[S*S];V img[S*S],back[S*S];
unsigned char frame[S*S*3/4];
V eye,rightV,up,center; float zoom,iso;
float sat(float v){return clamp(v,0.f,1.f);}
float smooth(float v){v=sat(v);return v*v*(3-2*v);}
float sq(float v){return v*v;}
V shader(V n,float ao,int id){
 n=n.unit();float x=n.dot(rightV),y=n.dot(up),z=fabs(n.dot(eye));
 bool latch=id==19,metal=(id>=10&&id<19)||(id>=21&&id<=56);
 float oc=.28f+.72f*sqrtf(ao+iso*(1-ao)*.77f);
 float key=sat(-.54f*x+.78f*y+.32f*z);
 float rim=powf(1-z,3)*.55f;
 float spec=expf(-sq((x+.43f)*10)-sq((y-.55f)*3))*.48f+expf(-sq((x-.92f)*17)-sq((y-.1f)*2))*.78f+expf(-sq((y-.83f)*14)-sq((x+.08)*2))*.45f;
 float fill=.3f+.62f*key+.19f*sat(.85f*x-.45f*y+.2f*z);
 V dye=latch?V{325,133,20}:metal?V{161,169,185}:V{118,126,142};
 if(id==99)dye={195,205,220};
 if(id==1||id==57)dye=dye*.62f;
 if(id>=36&&id<=52)dye={203,155,100};
 return (dye*fill+V{251,247,242}*((spec+rim)*(latch?.59f:metal?1.f:.47f)))*oc;
}
void render(Part&p){
 vector<Vert> a=p.v;
 for(auto&v:a){
  V q=v.p-center;
  float f=zoom/(1-q.dot(eye)/290);
  v.p={S*.5f+q.dot(rightV)*f,S*.5f-q.dot(up)*f,q.dot(eye)};
 }
 for(auto t:p.t){
  auto A=a[t.a],B=a[t.b],C=a[t.c];auto o=A.p,b=B.p-o,c=C.p-o;
  float d=b.x*c.y-b.y*c.x;if(fabs(d)<1e-5f)continue;d=1/d;
  int X=min(S-1,int(max({o.x,B.p.x,C.p.x}))),Y=min(S-1,int(max({o.y,B.p.y,C.p.y})));
  int x0=max(0,int(min({o.x,B.p.x,C.p.x}))),y0=max(0,int(min({o.y,B.p.y,C.p.y})));
  for(int y=y0;y<=Y;y++)for(int x=x0;x<=X;x++){
   float u=((x-o.x)*c.y-(y-o.y)*c.x)*d,v=((y-o.y)*b.x-(x-o.x)*b.y)*d,w=1-u-v;
   if(min({u,v,w})<0)continue;
   float depth=o.z+u*b.z+v*c.z;int i=y*S+x;
   if(depth<=zbuf[i])continue;
   zbuf[i]=depth;img[i]=shader(A.n*w+B.n*u+C.n*v,A.ao*w+B.ao*u+C.ao*v,p.id);
  }
 }
}
int main(int argc,char**argv){
 vector<Part> parts;int mode=atoi(argv[3]);ifstream file(mode?"latches.bin":"parts.bin",ios::binary);
 int id,n,m;while(file.read((char*)&id,4)){file.read((char*)&n,4);file.read((char*)&m,4);Part p{id};p.v.resize(n);p.t.resize(m);file.read((char*)p.v.data(),n*sizeof(Vert));file.read((char*)p.t.data(),m*sizeof(Tri));parts.push_back(move(p));}
 for(int k=atoi(argv[1]);k<atoi(argv[2]);k++){
  float t=k/60.f, az,el;
  iso=0;
  if(!mode){
   az=-1.51f+.365f*t+.13f*sinf(1.7f*t);
   el=.27f+.21f*sinf(t*.85f);
   center=V{0,19,96};
   zoom=S/(116.f+7.f*t);
  }else{
   az=.83f-.32f*t+.06f*sinf(1.65*t);
   el=.32f-.21f*sinf(1.04f*t);
   center=V{-14,9,118};
   zoom=S/51.f;
  }
  eye=V{sinf(az)*cosf(el),-cosf(az)*cosf(el),sinf(el)};
  rightV=V{0,0,1}.cross(eye).unit();up=eye.cross(rightV);
  fill_n(img,S*S,V{10,10,10});fill_n(zbuf,S*S,-1000.f);
  for(auto&p:parts)if(!mode||p.id==mode)render(p);
  int j=0;
  for(int y=0;y<S;y+=2)for(int x=0;x<S;x+=2){
   int i=y*S+x;V col={};for(int d:{0,1,S,S+1})col=col+(iso==0?img[i+d]:img[i+d]*(1-iso)+back[i+d]*iso)*.25f;
   for(auto l:{col.x,col.y,col.z})frame[j++]=clamp(l+.5f,0.f,255.f);
  }
  fwrite(frame,1,sizeof(frame),stdout);
 }
}
